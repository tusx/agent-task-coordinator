"""Exercise the real finalization code with fake CLI transports and disposable files."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

code = runpy.run_path("packaging/finalize.py")
main = code["main"]
tag = "v1.10.0"
sha = "a"*40
repo = "tusx/agent-task-coordinator"
root = "repos/" + repo
releases = root + "/releases"
env = dict(GITHUB_REPOSITORY=repo, GITHUB_REF="refs/heads/main", GITHUB_SHA=sha,
           GITHUB_ACTOR="tusx", GITHUB_TRIGGERING_ACTOR="tusx", GITHUB_EVENT_NAME="workflow_dispatch",
           VERSION=tag[1:], PREVIOUS_TAG="v1.9.0", GITHUB_RUN_ID="42", GITHUB_RUN_ATTEMPT="1",
           PUBLISH_REQUESTED="true", FINALIZE_LATEST="true", GH_TOKEN="mock", PATH="/usr/bin:/bin")


def sha256(content):
    return hashlib.sha256(content).hexdigest()


class Release(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(scratch.name)
        self.enterContext(patch.dict(os.environ, env, clear=True))
        self.enterContext(patch("subprocess.check_output", self.transport))
        self.enterContext(patch("time.sleep"))
        self.fault = ""
        self.writes = []
        self.observed = set()
        self.notes = f"Test release\n<!-- atc-publication 42/1/{sha} -->"
        Path("notes").write_text(self.notes)
        assets = []
        for name in code["FILES"]:
            if name == "SHA256SUMS":
                data = "".join(f"{sha256(n.encode())}  {n}\n" for n in code["FILES"][:2]).encode()
            else:
                data = name.encode()
            Path(name).write_bytes(data)
            assets.append(dict(name=name, size=len(data), digest="sha256:"+sha256(data), state="uploaded"))
        for name in ("coordinator", "vault"):
            Path(name+".digest").write_text("sha256:" + sha256(name.encode()))
        self.release = dict(id=123, tag_name=tag, draft=True, prerelease=False, body=self.notes, assets=assets)
        self.old = dict(id=99, tag_name="v1.9.0", draft=False, prerelease=False)

    def transport(self, args, **kwargs):
        if args[0] == "gh":
            self.assertEqual(args[1], "api")
            return json.dumps(self.github(args[2], args[3:]))
        self.assertEqual(set(kwargs["env"]), {"HOME", "XDG_RUNTIME_DIR", "PATH"})
        if args[0] == "skopeo":
            self.assertFalse(self.writes)
            if self.fault == "private":
                raise subprocess.CalledProcessError(1, args)
            name = "vault" if "/atc-vault" in str(args) else "coordinator"
            image = "docker://ghcr.io/tusx/atc-" + name
            if args[1] == "copy":
                self.assertIn("--src-no-creds", args)
                self.assertEqual(args[-2], image+"@sha256:"+sha256(name.encode()))
                dest = Path(args[-1].removeprefix("dir:"))
                dest.mkdir()
                (dest/"manifest.json").write_bytes(b"bad" if self.fault == "manifest" else name.encode())
                return b""
            self.assertIn("--no-creds", args)
            self.assertEqual(args[-1], image + ":" + tag)
            self.observed.add(name)
            return b"wrong" if self.fault == "retagged" else name.encode()
        self.assertEqual(args[0], "curl")
        self.assertIn("-qfsSL", args)
        dest = Path(args[-2])
        if args[-1] == "https://api.github.com/" + releases + "/latest":
            self.assertEqual(self.writes, ["publish", "latest"])
            dest.write_text(json.dumps(self.old if self.fault == "readback" else self.release))
            self.observed.add("readback")
        else:
            self.assertEqual(self.writes, ["publish"])
            self.assertEqual(args[-1], f"https://github.com/{repo}/releases/download/{tag}/{dest.name}")
            self.observed.add(dest.name)
            dest.write_bytes(b"bad" if self.fault == dest.name else Path(dest.name).read_bytes())
        return b""

    def github(self, endpoint, args):
        if endpoint in (root+"/commits/main", root+"/commits/"+tag):
            return {"sha": "b"*40 if self.fault == "moved" else sha}
        if endpoint == releases+"?per_page=100":
            self.assertEqual(args, ["--paginate", "--slurp"])
            other = dict(self.old)
            if self.fault == "newer" or (self.fault == "race" and self.writes):
                other["tag_name"] = "v2.0.0"
            return [[self.release], [other]]
        if endpoint == releases+"/latest":
            if self.fault == "existing":
                return dict(self.old, tag_name="v1.10.1")
            if "latest" in self.writes and self.fault != "api readback":
                return self.release
            return self.old
        self.assertEqual(endpoint, releases+"/123")
        if not self.writes:
            self.assertEqual(self.observed, {"coordinator", "vault"})
            self.assertEqual(args, ["--method", "PATCH", "-F", "draft=false", "-F", "prerelease=false",
                                    "-f", "make_latest=false"])
            self.writes.append("publish")
            self.release["draft"] = False
            if self.fault == "swapped":
                self.release["id"] += 1
        else:
            self.assertEqual(self.writes, ["publish"])
            self.assertTrue(set(code["FILES"]) <= self.observed)
            self.assertEqual(args, ["--method", "PATCH", "-f", "make_latest=true"])
            self.writes.append("latest")
        return self.release

    def test_full_release(self):
        main()
        self.assertEqual(self.writes, ["publish", "latest"])
        self.assertIn("readback", self.observed)

    def test_authorization(self):
        for key, value in dict(FINALIZE_LATEST="false", PUBLISH_REQUESTED="false",
                               GITHUB_ACTOR="other", GITHUB_TRIGGERING_ACTOR="other",
                               GITHUB_EVENT_NAME="pull_request", GITHUB_REF="refs/heads/test",
                               VERSION="1.10.0-rc.1", GITHUB_RUN_ID="43").items():
            with self.subTest(key=key), patch.dict(os.environ, {key:value}), self.assertRaises(ValueError):
                main()
        self.assertFalse(self.writes)

    def test_stop_before_publication(self):
        for self.fault in ("newer", "existing", "moved", "private", "manifest", "retagged"):
            with self.subTest(fault=self.fault), self.assertRaises((ValueError, subprocess.CalledProcessError)):
                main()
        self.fault = ""
        for changes in [dict(prerelease=True), dict(draft=False), dict(body="other draft"), dict(assets=[])]:
            with patch.dict(self.release, changes), self.assertRaises(ValueError):
                main()
        with patch.dict(self.release["assets"][0], digest=None), self.assertRaises(ValueError):
            main()
        Path("SHA256SUMS").write_text("corrupt")
        with self.assertRaises(ValueError):
            main()
        self.assertFalse(self.writes)

    def test_stop_before_latest(self):
        for self.fault in (*code["FILES"], "race", "swapped"):
            self.release.update(id=123, draft=True)
            self.writes.clear()
            self.observed.clear()
            with self.subTest(fault=self.fault), self.assertRaises(ValueError):
                main()
            self.assertEqual(self.writes, ["publish"])

    def test_readback_failure_never_rewrites(self):
        for self.fault in ("readback", "api readback"):
            self.release.update(draft=True)
            self.writes.clear()
            self.observed.clear()
            with self.subTest(fault=self.fault), self.assertRaises(ValueError):
                main()
            self.assertEqual(self.writes, ["publish", "latest"])


if __name__ == "__main__":
    unittest.main()
