#!/usr/bin/env bash
# Run from the repository root. A new directory per run prevents stale artifact reuse.
set -euo pipefail
umask 077
out=$(realpath -m "$1")
mkdir "$out"
version=$(cat VERSION)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $(node -p 'require("./coordinator/package.json").version') == "$version" ]]
grep -Fxq "export const version = '$version'," coordinator/core.ts
for dir in coordinator integrations/camofox; do
    (cd "$dir"
     npm ci --ignore-scripts --no-audit --no-fund
     npm audit --omit=dev --audit-level=high)
done
npm --prefix coordinator run check
node --check integrations/camofox/service.mjs
for suite in harness-options tools-access worker-feed; do
    ATC_DATA="$out/tmp/data" ATC_BACKUPS="$out/tmp/backups" node --experimental-strip-types "tests/$suite.mjs"
done
(
    cd device
    export GOTOOLCHAIN=local
    go mod download
    go mod verify
    go test -mod=readonly -count=1 ./...
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -mod=readonly -buildvcs=false -trimpath -o "$out/atc-device-linux-amd64" .
)
[[ $("$out/atc-device-linux-amd64" version) == "$version" ]]
bash tests/release-runner.sh
bash tests/release-publication.sh
python3 -I tests/release-latest.py
python3 tests/release-policy.py
cp scripts/install-runner.sh "$out/"
grep -Fq "$(sha256sum < scripts/install-runner.sh | cut -d' ' -f1)  install-runner.sh" README.md
for dir in coordinator integrations/vault; do
    name=${dir##*/}
    grep -Eq '^FROM [^ ]+@sha256:[0-9a-f]{64}$' "$dir/Containerfile"
    podman build --format docker --iidfile "$out/$name.id" \
        --label "org.opencontainers.image.source=https://github.com/tusx/agent-task-coordinator" \
        --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" \
        --label "org.opencontainers.image.version=$version" \
        -f "$dir/Containerfile" "$dir"
done
bash packaging/smoke.sh "$(cat "$out/coordinator.id")" "$(cat "$out/vault.id")"
for name in coordinator vault; do
    podman save --format docker-archive -o "$out/$name.tar" "$(cat "$out/$name.id")"
    skopeo inspect --raw "docker-archive:$out/$name.tar" > "$out/$name.manifest"
    [[ $(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).config.digest" "$out/$name.manifest") == "$(cat "$out/$name.id")" ]]
done
git diff --exit-code -- device/go.mod device/go.sum coordinator/package-lock.json integrations/camofox/package-lock.json
cd "$out"
sha256sum atc-device-linux-amd64 install-runner.sh > SHA256SUMS
sha256sum coordinator.tar vault.tar SHA256SUMS > bundle.sha256
echo "Validated ATC $version"
