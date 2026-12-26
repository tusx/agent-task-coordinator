#!/usr/bin/env bash
# No registry, token, daemon or GitHub access. Only test artifacts in a temporary directory.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
export fixture
mkdir "$fixture/tools" "$fixture/out"
export GITHUB_ACTOR=tusx GITHUB_TRIGGERING_ACTOR=tusx GITHUB_EVENT_NAME=workflow_dispatch
export GITHUB_REPOSITORY=tusx/agent-task-coordinator GITHUB_REF=refs/heads/main GITHUB_SHA=abc123
export VERSION=1.2.1 GH_TOKEN=synthetic PATH="$fixture/tools:/usr/bin:/bin"
cat > "$fixture/tools/gh" <<'MOCK'
#!/bin/bash
set -eu
case $1 in
  api) if [[ $2 == */commits/* ]]; then echo abc123; else echo v1.2.0; fi ;;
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
publish() { bash packaging/publish.sh "$fixture/out" >/dev/null; }
if GITHUB_ACTOR=other publish || VERSION=1.2.0 publish; then exit 1; fi
echo corrupt > "$fixture/out/vault.tar"
if publish 2>/dev/null; then exit 1; fi
[[ ! -s $fixture/pushed ]]
: > "$fixture/out/vault.tar"
publish
[[ -e $fixture/draft && $(wc -l < "$fixture/pushed") == 2 ]]
grep -q 'install-runner.sh --release 1.2.1' "$fixture/out/notes"
if publish 2>/dev/null; then exit 1; fi
[[ $(wc -l < "$fixture/pushed") == 2 ]]
echo 'PASS owner, baseline, digest and collision guards, two image pushes and draft in fake registry'
