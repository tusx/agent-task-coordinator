"""Render only reviewed Markdown. Git history and GitHub output are data, never shell code."""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = "tusx/agent-task-coordinator"
URL = "https://github.com/" + REPO
TEMPLATE = Path(__file__).resolve().parents[1] / ".github/RELEASE_TEMPLATE.md"
SLOT = re.compile(r"{{([a-z_]+)}}")


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def render(template, values):
    if set(SLOT.findall(template)) != set(values) or any(x in SLOT.sub("", template) for x in ("{{", "}}")):
        raise ValueError("Missing or unknown release template field")
    notes = SLOT.sub(lambda m: values[m[1]], template)
    if len(notes.encode()) > 120000:
        raise ValueError("Review oversized notes before publication")
    return notes


def history(base, tag, changes):
    span = f"refs/tags/{base}..refs/tags/{tag}"
    paths = command("git", "diff", "--name-only", span).splitlines()
    labels = {"device": "worker", "coordinator": "coordinator", "integrations": "integrations",
              "scripts": "installation", ".github": "GitHub automation", "packaging": "packages",
              "tests": "tests", "docs": "documentation", "README.md": "documentation"}
    areas = sorted({labels[p.split("/")[0]] for p in paths if p.split("/")[0] in labels})
    commits = command("git", "log", "--first-parent", "--no-merges", "--format=%H %s", span)
    rows = []
    for line in commits.splitlines():
        sha, _, title = line.partition(" ")
        pr = re.search(r"\(#([0-9]+)\)$", title)
        if pr and re.search(r"/pull/" + pr[1] + r"\b", changes):
            continue
        title = title.replace("`", "'")[:180] or "Untitled commit"
        rows.append(f"- [{sha[:10]}]({URL}/commit/{sha}) `{title}`")
    if len(rows) > 25:
        rows[25:] = [f"- {len(rows)-25} more commits in the full comparison above."]
    direct = "### Additional first-parent commits\n\n" + "\n".join(rows) if rows else ""
    count = command("git", "rev-list", "--count", "--no-merges", span)
    scope = ", ".join(areas) if areas else "repository files"
    unit = "commit" if count == "1" else "commits"
    files = "file" if len(paths) == 1 else "files"
    stats = f"The comparison with {base} covers {count} non-merge {unit} and {len(paths)} changed {files}. Areas affected include {scope}."
    return stats, direct


def prepare(out):
    base, version = os.environ["PREVIOUS_TAG"], os.environ["VERSION"]
    tag = "v" + version
    sha, run = os.environ["GITHUB_SHA"], os.environ["GITHUB_RUN_ID"]
    if not all(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", t) for t in (base, tag)):
        raise ValueError("Invalid release range")
    if not re.fullmatch("[a-f0-9]{40}", sha) or not run.isdecimal() or base == tag:
        raise ValueError("Invalid release metadata")
    if command("git", "rev-parse", f"refs/tags/{tag}^{{commit}}") != sha:
        raise ValueError("Release tag moved")
    subprocess.run(["git", "merge-base", "--is-ancestor", "refs/tags/" + base, sha], check=True)
    api = f"repos/{REPO}/releases"
    prior = json.loads(command("gh", "api", f"{api}/tags/{base}"))
    if prior["draft"] is not False or prior["prerelease"] is not False or prior["tag_name"] != base:
        raise ValueError("Previous release must be published and stable")
    response = command("gh", "api", "--method", "POST", f"{api}/generate-notes",
                       "-f", "tag_name=" + tag, "-f", "previous_tag_name=" + base,
                       "-f", "configuration_file_path=.github/release.yml")
    changes = json.loads(response)["body"].strip()
    changes = re.sub(r"^## What's Changed\s*", "", changes, count=1)
    comparison = f"{URL}/compare/{base}...{tag}"
    changes = changes.removesuffix("**Full Changelog**: " + comparison).strip()
    stats, direct = history(base, tag, changes)
    summary = os.environ.get("RELEASE_SUMMARY", "").strip()
    if not summary and Path("CHANGELOG.md").is_file():
        text = Path("CHANGELOG.md").read_text()
        section = re.search(r"^## v?" + re.escape(version) + r"[ \t]*\n(.*?)(?=^## |\Z)", text, re.M | re.S)
        if section:
            summary = section[1].strip()
    if not summary:
        titles = command("git", "log", "--no-merges", "-3", "--format=%s", f"refs/tags/{base}..refs/tags/{tag}")
        quotes = ["`" + title.replace("`", "'")[:150] + "`" for title in titles.splitlines()]
        if quotes:
            summary = "**Recent changes**\n\n" + "\n".join("- " + q for q in quotes)
    validation = (f"[ATC package checks]({URL}/actions/runs/{run}) passed for [{sha[:10]}]({URL}/commit/{sha}). "
                  "Coverage included the Go worker, TypeScript, installer and rollback fixtures, "
                  "coordinator health and storage, and an isolated vault round trip. "
                  "The installer tests simulate systemd and use disposable identities.")
    data = dict(tag=tag, version=version, previous=base, url=URL, sha=sha,
                summary=(summary + "\n\n" + stats).strip(), direct=direct,
                changes=changes or "See the full comparison for changes outside pull requests.", validation=validation,
                worker=hashlib.sha256((out/"atc-device-linux-amd64").read_bytes()).hexdigest(),
                installer=hashlib.sha256((out/"install-runner.sh").read_bytes()).hexdigest())
    # Validate the complete layout before either irreversible registry push.
    dummy = "sha256:" + "0"*64
    render(TEMPLATE.read_text(), dict(data, coordinator=dummy, vault=dummy))
    (out/"notes.json").write_text(json.dumps(data))


def finish(out):
    data = json.loads((out/"notes.json").read_text())
    for name in ("coordinator", "vault"):
        digest = (out/(name+".digest")).read_text().strip()
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
            raise ValueError("Invalid registry digest")
        data[name] = digest
    (out/"notes").write_text(render(TEMPLATE.read_text(), data))


if __name__ == "__main__":
    {"prepare": prepare, "finish": finish}[sys.argv[1]](Path(sys.argv[2]).resolve())
