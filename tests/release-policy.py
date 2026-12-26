"""Offline release policy fixtures. No GitHub credentials or HTTP requests."""
import json
import runpy
from datetime import datetime, timezone

policy = runpy.run_path("packaging/dependency_merge.py")
step = runpy.run_path("packaging/version.py")["next_tag"]
for kind, tag in {"own":"v2.0.0", "upstream":"v1.3.0", "hotfix":"v1.2.1"}.items():
    assert step("v1.2.0", kind) == tag
bot = {"login": policy["BOT"]}
repo = {"full_name": policy["REPO"]}
sha = "a"*40
now = datetime.now(timezone.utc)
job = dict(name=policy["CHECK"], head_sha=sha, run_id=101, run_attempt=1,
           completed_at=now.isoformat(), conclusion="success")
fixture = dict(
    run=dict(id=101, run_attempt=1, head_sha=sha, path=".github/workflows/packages.yml",
             event="pull_request", actor=bot, head_repository=repo, status="completed", conclusion="success"),
    pr=dict(user=bot, state="open", draft=False, mergeable=True, mergeable_state="clean",
            head=dict(repo=repo, sha=sha, ref="dependabot/go_modules/device/test"),
            base=dict(repo=repo, ref="main", sha="b"*40), changed_files=2, commits=1),
    files=[dict(filename="device/go.mod", status="modified"), dict(filename="device/go.sum", status="modified")],
    commits=[dict(author=bot, sha=sha, commit=dict(verification=dict(verified=True)))],
    protection=dict(autoMergeAllowed=True, ref=dict(target=dict(oid="b"*40), branchProtectionRule=dict(
        requiresCodeOwnerReviews=True, dismissesStaleReviews=True, requiresStatusChecks=True, requiresStrictStatusChecks=True, isAdminEnforced=True,
        requiredStatusChecks=[dict(context=job["name"], app=dict(slug="github-actions"))]))),
    jobs=[job])
eligible = policy["eligible"]
eligible(**fixture, now=now)
for path, value in [
    ("pr.head.sha","c"*40), ("pr.base.ref","dev"), ("pr.draft",True), ("pr.mergeable_state","behind"),
    ("pr.user.login","other"), ("pr.head.repo.full_name","fork/name"), ("pr.changed_files",3),
    ("commits.0.commit.verification.verified",False), ("commits.0.author.login","other"),
    ("files.0.filename",".github/workflows/packages.yml"), ("files.1.filename","coordinator/package.json"),
    ("files.1.status","renamed"), ("protection.autoMergeAllowed",False),
    ("protection.ref.branchProtectionRule.requiresCodeOwnerReviews",False),
    ("protection.ref.branchProtectionRule.dismissesStaleReviews",False),
    ("protection.ref.branchProtectionRule",None), ("protection.ref.branchProtectionRule.isAdminEnforced",False),
    ("protection.ref.branchProtectionRule.requiresStrictStatusChecks",False),
    ("protection.ref.branchProtectionRule.requiredStatusChecks",[]),
    ("jobs.0.conclusion","failure"), ("jobs.0.completed_at","2024-01-01T00:00:00Z"),
    ("jobs.0.run_attempt",2), ("jobs.0.head_sha","f"*40), ("run.event","push"),
    ("run.path",".github/workflows/other.yml"), ("run.conclusion","cancelled")
]:
    args = json.loads(json.dumps(fixture))
    target = args
    *parts, key = path.split(".")
    for part in parts:
        target = target[int(part) if part.isdigit() else part]
    target[key] = value
    try:
        eligible(**args, now=now)
    except ValueError:
        continue
    raise AssertionError("Allowed invalid fixture " + path)
print("PASS three version steps, one eligible bot PR and 26 blocked cases")
