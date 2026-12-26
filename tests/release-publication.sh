#!/usr/bin/env bash
# No registry, token, daemon or GitHub access. Only test artifacts in a temporary directory.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export fixture
mkdir "$fixture/tools" "$fixture/out"
export GITHUB_ACTOR=tusx GITHUB_TRIGGERING_ACTOR=tusx GITHUB_EVENT_NAME=workflow_dispatch
export GITHUB_REPOSITORY=tusx/agent-task-coordinator GITHUB_REF=refs/heads/main GITHUB_RUN_ID=123
unset FINALIZE_LATEST PUBLISH_REQUESTED
export VERSION=1.2.1 GH_TOKEN=synthetic PATH="$fixture/tools:/usr/bin:/bin"
cat > "$fixture/tools/gh" <<'MOCK'
#!/bin/bash
set -eu
case $1 in
  api)
    case $2 in
      */commits/*) echo "$GITHUB_SHA" ;;
      --paginate) echo v1.2.0 ;;
      */releases/tags/v1.2.0)
        if [[ ${PRERELEASE:-} == yes ]]; then
          echo '{"tag_name":"v1.2.0","prerelease":true,"draft":false}'
          exit
        fi
        echo '{"tag_name":"v1.2.0","prerelease":false,"draft":false}' ;;
      --method)
        [[ $3 == POST && $4 == */releases/generate-notes && $6 == tag_name=v1.2.1 &&
           $8 == previous_tag_name=v1.2.0 && ${10} == configuration_file_path=.github/release.yml ]]
        [[ ${FAIL_NOTES:-} != yes ]] || exit 1
        echo '{"body":"### Fixes\n- Fix a fixture in https://github.com/tusx/agent-task-coordinator/pull/44"}' ;;
      *) exit 1 ;;
    esac ;;
  release) [[ $* == *"--draft --verify-tag"* ]]; touch "$fixture/draft" ;;
  *) exit 1 ;;
esac
MOCK
cat > "$fixture/tools/skopeo" <<'MOCK'
#!/bin/bash
set -eu
name=${!#}
case $1 in
  login) read -r token || test "$token" = synthetic ;;
  inspect)
    if grep -Fxq "$name" "$fixture/pushed"; then echo fixture
    else echo 'manifest unknown' >&2; exit 1; fi ;;
  copy)
    [[ $name == docker://ghcr.io/tusx/atc-*:v1.2.1 && $4 == --digestfile ]]
    echo "$name" >> "$fixture/pushed"
    echo "sha256:$(echo fixture | sha256sum | cut -d' ' -f1)" > "$5" ;;
  *) exit 1 ;;
esac
MOCK
chmod 700 "$fixture/tools/"*
[[ $(command -v gh) == "$fixture/tools/gh" && $(command -v skopeo) == "$fixture/tools/skopeo" ]]
touch "$fixture/pushed"
(
    cd "$fixture/out"
    touch atc-device-linux-amd64 install-runner.sh coordinator.tar vault.tar
    sha256sum atc-device-linux-amd64 install-runner.sh > SHA256SUMS
    sha256sum coordinator.tar vault.tar SHA256SUMS > bundle.sha256
)
# Use real annotated tags and a mix of direct and squashed changes in a disposable repo.
mkdir "$fixture/history"
cp -r packaging .github "$fixture/history/"
cd "$fixture/history"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q
git config user.name Fixture
git config user.email fixture@example.invalid
echo 1.2.0 > VERSION
git add VERSION
git commit -qm 'Old history'
git tag -a v1.2.0 -m baseline
mkdir device
echo worker > device/example
git add device
git commit -qm 'Fix a fixture (#44)'
echo 1.2.1 > VERSION
git add VERSION
git commit -qm 'Direct worker correction'
git tag -a v1.2.1 -m release
git tag v1.3.0-beta
GITHUB_SHA=$(git rev-parse HEAD)
PREVIOUS_TAG=$(python3 packaging/version.py v1.2.1 hotfix)
export GITHUB_SHA PREVIOUS_TAG
[[ $PREVIOUS_TAG == v1.2.0 ]]
publish() { bash packaging/publish.sh "$fixture/out" >/dev/null; }
if FINALIZE_LATEST=true PUBLISH_REQUESTED=false publish; then exit 1; fi
if GITHUB_ACTOR=other publish || VERSION=1.2.0 publish; then exit 1; fi
echo corrupt > "$fixture/out/vault.tar"
if publish 2>/dev/null; then exit 1; fi
[[ ! -s $fixture/pushed ]]
: > "$fixture/out/vault.tar"
if PRERELEASE=yes publish 2>/dev/null; then exit 1; fi
if FAIL_NOTES=yes publish 2>/dev/null; then exit 1; fi
if PREVIOUS_TAG=v1.2.1 publish 2>/dev/null; then exit 1; fi
cp .github/RELEASE_TEMPLATE.md "$fixture/template"
echo '{{typo}}' >> .github/RELEASE_TEMPLATE.md
if publish 2>/dev/null; then exit 1; fi
[[ ! -s $fixture/pushed ]]
cp "$fixture/template" .github/RELEASE_TEMPLATE.md
echo 'Owner checklist' >> .github/RELEASE_TEMPLATE.md
python3 -I packaging/release_notes.py prepare "$fixture/out"
grep -Fq 'Recent changes' "$fixture/out/notes.json"
printf '## 1.2.1\n\nSpecific highlights\n\n## 1.2.0\n\nOld highlights\n' > CHANGELOG.md
python3 -I packaging/release_notes.py prepare "$fixture/out"
grep -Fq 'Specific highlights' "$fixture/out/notes.json"
if grep -Fq 'Old highlights' "$fixture/out/notes.json"; then exit 1; fi
# shellcheck disable=SC2016
export RELEASE_SUMMARY='Owner highlights $(touch injected) {{tag}}'
publish
[[ ! -e injected ]]
# shellcheck disable=SC2016
grep -Fq 'Owner highlights $(touch injected) {{tag}}' "$fixture/out/notes"
for expected in 'Owner checklist' 'compare/v1.2.0...v1.2.1' 'Direct worker correction' \
                '### Fixes' 'actions/runs/123' 'atc-vault@sha256:' 'atc-coordinator@sha256:' \
                'Upgrade and rollback' 'sha256sum -c'; do
    grep -Fq "$expected" "$fixture/out/notes"
done
if grep -Eq 'Old history|Specific highlights|Fix a fixture \(#44\)' "$fixture/out/notes"; then exit 1; fi
echo 'PASS owner and changelog highlights, commit fallback, categorized PRs, direct history, range, template and fail-closed preflight'
[[ -e $fixture/draft && $(wc -l < "$fixture/pushed") == 2 ]]
grep -q 'install-runner.sh --release 1.2.1' "$fixture/out/notes"
if publish 2>/dev/null; then exit 1; fi
[[ $(wc -l < "$fixture/pushed") == 2 ]]
echo 'PASS owner, baseline, digest and collision guards, two image pushes and draft in fake registry'
