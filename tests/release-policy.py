"""Offline release policy fixtures. No GitHub credentials or HTTP requests."""
import json
import runpy
import os
import tempfile
from unittest.mock import patch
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
    protection=dict(repository=dict(**repo, allow_auto_merge=True), expected_base="b"*40,
        branch=dict(name="main", protected=True, commit=dict(sha="b"*40)),
        rules=[
            dict(type="pull_request", parameters=dict(require_code_owner_review=True,
                                                       dismiss_stale_reviews_on_push=True)),
            dict(type="required_status_checks", parameters=dict(strict_required_status_checks_policy=True,
                required_status_checks=[dict(context=job["name"], integration_id=15368)]))]),
    jobs=[job])
eligible = policy["eligible"]
eligible(**fixture, now=now)
for path, value in [
    ("pr.head.sha","c"*40), ("pr.base.ref","dev"), ("pr.draft",True), ("pr.mergeable_state","behind"),
    ("pr.user.login","other"), ("pr.head.repo.full_name","fork/name"), ("pr.changed_files",3),
    ("commits.0.commit.verification.verified",False), ("commits.0.author.login","other"),
    ("files.0.filename",".github/workflows/packages.yml"), ("files.1.filename","coordinator/package.json"),
    ("files.1.status","renamed"), ("protection.repository.allow_auto_merge",False),
    ("protection.branch.protected",False), ("protection.branch.name","dev"),
    ("protection.branch.commit.sha","d"*40), ("pr.base.sha","d"*40),
    ("protection.rules",[]), ("protection.rules.0.type","unrelated"),
    ("protection.rules.0.parameters.require_code_owner_review",False),
    ("protection.rules.0.parameters.dismiss_stale_reviews_on_push",False),
    ("protection.rules.1.parameters.strict_required_status_checks_policy",False),
    ("protection.rules.1.parameters.required_status_checks",[]),
    ("protection.rules.1.parameters.required_status_checks.0.context","Unrelated"),
    ("protection.rules.1.parameters.required_status_checks.0.integration_id",None),
    ("protection.rules.1.parameters.required_status_checks.0.integration_id",1),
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
print("PASS version steps, eligible bot PR and denied protection, path, actor, run and SHA cases")

# Exercise the entire trusted workflow against a fake REST backend. No checkout of PR code.
root = "repos/" + policy["REPO"]
path = root + "/actions/runs/101"
pull = root + "/pulls/7"
protection = fixture["protection"]
responses = {
    root: repo,  # No admin-only allow_auto_merge field. Explicit opt-in still required.
    path: dict(fixture["run"], workflow_id=42, pull_requests=[dict(number=7)]),
    root + "/actions/workflows/packages.yml": dict(id=42),
    pull: fixture["pr"], pull + "/files?per_page=100":fixture["files"],
    pull + "/commits?per_page=100":fixture["commits"], path + "/jobs?filter=latest":dict(jobs=[job]),
    root + "/rules/branches/main":protection["rules"], root + "/branches/main":protection["branch"],
}
merges = []


def fake_api(endpoint, *args):
    if endpoint == pull + "/merge":
        assert args == ("--method", "PUT", "-f", "merge_method=squash", "-f", "sha=" + sha)
        merges.append(endpoint)
        return {"merged": True}
    assert not args
    return responses[endpoint]


main = policy["main"]
with tempfile.NamedTemporaryFile(mode="w") as event:
    json.dump({"workflow_run":responses[path]}, event)
    event.flush()
    env = dict(ENABLED="true", GITHUB_REPOSITORY=policy["REPO"], GITHUB_EVENT_NAME="workflow_run",
               GITHUB_REF="refs/heads/main", GITHUB_SHA="b"*40, GITHUB_EVENT_PATH=event.name)
    with patch.dict(os.environ, env, clear=True), patch.dict(main.__globals__, api=fake_api):
        main()
        assert merges == [pull + "/merge"]
        for override, switch in [({}, "false"), ({root:dict(repo, allow_auto_merge=False)}, "true"),
                                 ({root + "/rules/branches/main":[]}, "true")]:
            with patch.dict(responses, override), patch.dict(os.environ, ENABLED=switch):
                try:
                    main()
                except ValueError:
                    continue
                raise AssertionError("Expected a closed gate")
        assert len(merges) == 1
print("PASS Actions REST flow, hidden setting with opt-in, disabled opt-in, disabled repository and missing rules")
