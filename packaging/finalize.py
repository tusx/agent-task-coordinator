"""Finalize only the draft from this owner dispatch. Never run for tags, pushes or PRs."""
import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

REPO = "tusx/agent-task-coordinator"
ROOT = "repos/" + REPO
RELEASES = ROOT + "/releases"
FILES = ("atc-device-linux-amd64", "install-runner.sh", "SHA256SUMS")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def version(tag):
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag), "Expected a stable vX.Y.Z tag")
    return tuple(map(int, tag[1:].split(".")))


def api(endpoint, *args):
    return json.loads(subprocess.check_output(["gh", "api", endpoint, *args], timeout=60))


def anonymous(home, *args):
    # Neither the Actions token nor the publisher's registry auth is available here.
    env = {"PATH": os.environ["PATH"], "HOME": home, "XDG_RUNTIME_DIR": home}
    return subprocess.check_output(args, env=env, timeout=150, stderr=subprocess.DEVNULL)


def public_images(tag):
    for name in ("coordinator", "vault"):
        digest = Path(name + ".digest").read_text().strip()
        require(re.fullmatch("sha256:[0-9a-f]{64}", digest), "Invalid image digest")
        image = "docker://ghcr.io/tusx/atc-" + name
        with tempfile.TemporaryDirectory() as home:
            dest = Path(home) / "pull"
            anonymous(home, "skopeo", "copy", "--src-no-creds", "--preserve-digests",
                      image + "@" + digest, "dir:" + str(dest))
            require(checksum(dest / "manifest.json") == digest, "Anonymous image pull mismatch")
            manifest = anonymous(home, "skopeo", "inspect", "--no-creds", "--raw", image + ":" + tag)
            require("sha256:" + hashlib.sha256(manifest).hexdigest() == digest, "Image tag changed")


def checksum(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def download(home, url, dest, limit):
    anonymous(home, "curl", "-qfsSL", "--proto", "=https", "--proto-redir", "=https",
              "--max-time", "45", "--max-filesize", str(limit), "--output", str(dest), url)


def public_files(tag):
    with tempfile.TemporaryDirectory() as home:
        for name in FILES:
            url = f"https://github.com/{REPO}/releases/download/{tag}/{name}"
            path = Path(home) / name
            download(home, url, path, Path(name).stat().st_size)
            require(checksum(path) == checksum(Path(name)), "Public download mismatch for " + name)


def same_release(release, tag, rid, draft):
    require(release["id"] == rid and release["tag_name"] == tag and
            release["draft"] is draft and release["prerelease"] is False, "Unexpected release or state")


def validate_assets(release):
    assets = release["assets"]
    require(len(assets) == len(FILES) and {a["name"] for a in assets} == set(FILES),
            "Unexpected release files")
    for asset in assets:
        path = Path(asset["name"])
        require(asset["state"] == "uploaded" and asset["digest"] == checksum(path)
                and asset["size"] == path.stat().st_size > 0, "Incomplete or changed release assets")


def candidate(tag, sha, rid=None):
    require(api(ROOT + "/commits/main")["sha"] == sha and
            api(ROOT + "/commits/" + tag)["sha"] == sha, "Main or the release tag moved")
    pages = api(RELEASES + "?per_page=100", "--paginate", "--slurp")
    matches = []
    for page in pages:
        for item in page:
            if item["tag_name"] == tag:
                matches.append(item)
            elif item["draft"] is False and item["prerelease"] is False:
                require(version(item["tag_name"]) < version(tag), "A newer or equal full release exists")
    require(len(matches) == 1, "Expected one matching release")
    release = matches[0]
    require(type(release["id"]) is int and release["id"] > 0, "Invalid release ID")
    same_release(release, tag, release["id"] if rid is None else rid, rid is None)
    require(release["body"].strip() == Path("notes").read_text().strip(), "Draft changed during publication")
    validate_assets(release)
    current = api(RELEASES + "/latest")
    require(current["draft"] is False and current["prerelease"] is False
            and version(current["tag_name"]) < version(tag), "Latest already at or beyond this version")
    return release["id"]


def verify_latest(tag, rid):
    same_release(api(RELEASES + "/latest"), tag, rid, False)
    with tempfile.TemporaryDirectory() as home:
        dest = Path(home) / "latest.json"
        download(home, "https://api.github.com/" + RELEASES + "/latest", dest, 2_000_000)
        same_release(json.loads(dest.read_bytes()), tag, rid, False)


def retry_read(check, *args):
    # Allow for CDN propagation. Never retry a mutation automatically.
    for attempt in range(4):
        try:
            return check(*args)
        except (subprocess.SubprocessError, ValueError):
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


def main():
    env = os.environ
    require(env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and env["GITHUB_REPOSITORY"] == REPO
            and env["GITHUB_REF"] == "refs/heads/main" and env["GITHUB_ACTOR"] == "tusx"
            and env["GITHUB_TRIGGERING_ACTOR"] == "tusx"
            and env["PUBLISH_REQUESTED"] == env["FINALIZE_LATEST"] == "true",
            "Explicit owner publication and finalization required")
    tag, sha = "v" + env["VERSION"], env["GITHUB_SHA"]
    require(version(tag) > version(env["PREVIOUS_TAG"]) >= (1, 2, 0)
            and re.fullmatch("[a-f0-9]{40}", sha), "Invalid release step")
    marker = f"<!-- atc-publication {env['GITHUB_RUN_ID']}/{env['GITHUB_RUN_ATTEMPT']}/{sha} -->"
    require(Path("notes").read_text().strip().endswith(marker), "Unrelated draft")
    expected = "".join(checksum(Path(name))[7:] + "  " + name + "\n" for name in FILES[:2])
    require(Path("SHA256SUMS").read_text() == expected, "Worker or installer checksum mismatch")
    print("Checking anonymous GHCR pulls before publishing the draft.", flush=True)
    public_images(tag)
    rid = candidate(tag, sha)
    endpoint = RELEASES + "/" + str(rid)
    full = api(endpoint, "--method", "PATCH", "-F", "draft=false", "-F", "prerelease=false",
               "-f", "make_latest=false")
    same_release(full, tag, rid, False)
    print("Full release is public. Verifying all downloads before requesting Latest.", flush=True)
    retry_read(public_files, tag)
    candidate(tag, sha, rid)
    promoted = api(endpoint, "--method", "PATCH", "-f", "make_latest=true")
    same_release(promoted, tag, rid, False)
    retry_read(verify_latest, tag, rid)
    print(f"Verified GitHub Latest for {tag} (release {rid}) publicly and through the API.")


if __name__ == "__main__":
    main()
