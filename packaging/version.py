"""Enforce the owner-selected version step before publication."""
import re
import subprocess
import sys
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def next_tag(base, kind):
    a, b, c = map(int, base.removeprefix("v").split("."))
    return {"own": f"v{a+1}.0.0", "upstream": f"v{a}.{b+1}.0",
            "hotfix": f"v{a}.{b}.{c+1}"}[kind]


def check(tag, kind):
    if tag != "v" + Path("VERSION").read_text().strip() or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError("Enter the exact tag corresponding to VERSION")
    if git("rev-parse", "refs/tags/" + tag + "^{commit}") != git("rev-parse", "HEAD"):
        raise ValueError("Tag must identify this build")
    tags = git("tag", "--list", "--sort=-version:refname").splitlines()
    base = next(t for t in tags if t != tag and re.fullmatch(r"v\d+\.\d+\.\d+", t))
    if tag != next_tag(base, kind) or tag == "v1.2.0":
        raise ValueError("Unexpected release step from " + base)
    subprocess.run(["git", "merge-base", "--is-ancestor", "refs/tags/" + base, "HEAD"], check=True)
    return base


if __name__ == "__main__":
    print(check(*sys.argv[1:]))
