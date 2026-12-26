"""Trusted main only. Read GitHub metadata, never execute PR content."""
import json
import os
import re
import subprocess
from datetime import datetime, timezone

REPO = "tusx/agent-task-coordinator"
BOT = "dependabot[bot]"
CHECK = "ATC package checks"
GROUPS = (
    {"coordinator/package.json", "coordinator/package-lock.json"},
    {"integrations/camofox/package.json", "integrations/camofox/package-lock.json"},
    {"integrations/vault/requirements.txt"},
    {"device/go.mod", "device/go.sum"},
)
RULE = """query {
  repository(owner:"tusx", name:"agent-task-coordinator") {
    autoMergeAllowed
    ref(qualifiedName:"refs/heads/main") {
      target { oid }
      branchProtectionRule {
        requiresStatusChecks requiresStrictStatusChecks isAdminEnforced
        requiresCodeOwnerReviews dismissesStaleReviews
        requiredStatusChecks { context app { slug } }
      }
    }
  }
}"""


def api(path, *args):
    return json.loads(subprocess.check_output(["gh", "api", path, *args], text=True))


def require(ok):
    if not ok:
        raise ValueError("No automatic merge. Review manually.")


def eligible(run, pr, files, commits, protection, jobs, now):
    sha = run["head_sha"]
    require(run["path"] == ".github/workflows/packages.yml" and run["event"] == "pull_request")
    require(run["head_repository"]["full_name"] == REPO and run["actor"]["login"] == BOT)
    require(run["status"] == "completed" and run["conclusion"] == "success")
    require(re.fullmatch("[a-f0-9]{40}", sha) and pr["head"]["sha"] == sha)
    require(pr["base"]["repo"]["full_name"] == pr["head"]["repo"]["full_name"] == REPO)
    require(pr["user"]["login"] == BOT and pr["head"]["ref"].startswith("dependabot/"))
    require(pr["state"] == "open" and not pr["draft"] and pr["base"]["ref"] == "main")
    require(pr["mergeable"] is True and pr["mergeable_state"] == "clean")
    require(0 < len(commits) == pr["commits"] <= 10 and commits[-1]["sha"] == sha)
    require(all(c["author"]["login"] == BOT and c["commit"]["verification"]["verified"] is True
                for c in commits))
    require(0 < len(files) == pr["changed_files"] <= 2)
    require(all(f["status"] == "modified" and "previous_filename" not in f for f in files))
    require(any({f["filename"] for f in files} <= group for group in GROUPS))
    ref = protection["ref"]
    require(protection["autoMergeAllowed"] and ref["target"]["oid"] == pr["base"]["sha"])
    rule = ref["branchProtectionRule"]
    require(rule and rule["requiresStatusChecks"] and rule["requiresStrictStatusChecks"]
            and rule["isAdminEnforced"] and rule["requiresCodeOwnerReviews"]
            and rule["dismissesStaleReviews"])
    require(any(c["context"] == CHECK and (c["app"] or {}).get("slug") == "github-actions"
                for c in rule["requiredStatusChecks"]))
    checks = [j for j in jobs if j["name"] == CHECK]
    require(len(checks) == 1)
    check = checks[0]
    require(check["head_sha"] == sha and check["run_id"] == run["id"]
            and check["run_attempt"] == run["run_attempt"] and check["conclusion"] == "success")
    completed = datetime.fromisoformat(check["completed_at"].replace("Z", "+00:00"))
    require(0 <= (now - completed).total_seconds() <= 1800)


def main():
    require(os.environ["ENABLED"] == "true" and os.environ["GITHUB_REPOSITORY"] == REPO)
    require(os.environ["GITHUB_EVENT_NAME"] == "workflow_run" and os.environ["GITHUB_REF"] == "refs/heads/main")
    with open(os.environ["GITHUB_EVENT_PATH"]) as event:
        trigger = json.load(event)["workflow_run"]
    root = "repos/" + REPO
    path = root + "/actions/runs/" + str(int(trigger["id"]))
    run = api(path)
    require(run["run_attempt"] == trigger["run_attempt"] and run["head_sha"] == trigger["head_sha"])
    require(run["workflow_id"] == api(root + "/actions/workflows/packages.yml")["id"])
    if len(run["pull_requests"]) != 1:
        print("No unique pull request. Owner review required.")
        return
    number = int(run["pull_requests"][0]["number"])
    pr_path = root + "/pulls/" + str(number)
    pr = api(pr_path)
    if pr["user"]["login"] != BOT or pr["state"] != "open":
        return
    files = api(pr_path + "/files?per_page=100")
    if not any({f["filename"] for f in files} <= group for group in GROUPS):
        print("Owner review required for these paths.")
        return
    commits = api(pr_path + "/commits?per_page=100")
    jobs = api(path + "/jobs?filter=latest")["jobs"]
    protection = api("graphql", "-f", "query=" + RULE)["data"]["repository"]
    require(protection["ref"]["target"]["oid"] == os.environ["GITHUB_SHA"])
    require(api(root + "/branches/main")["protected"] is True)
    eligible(run, api(pr_path), files, commits, protection, jobs, datetime.now(timezone.utc))
    # Normal GitHub checks still apply. A moved head is rejected by the merge API.
    result = api(pr_path + "/merge", "--method", "PUT", "-f", "merge_method=squash",
                 "-f", "sha=" + run["head_sha"])
    require(result["merged"] is True)


if __name__ == "__main__":
    main()
