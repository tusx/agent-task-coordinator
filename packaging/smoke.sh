#!/usr/bin/env bash
# Only accept local image IDs from a build. No host ports, profiles or persistent volumes.
set -euo pipefail
[[ $1 =~ ^(sha256:)?[a-f0-9]{64}$ && $2 =~ ^(sha256:)?[a-f0-9]{64}$ ]]
version=$(cat VERSION)
uid=$(id -u)
gid=$(id -g)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -m700 "$tmp/data" "$tmp/backups"
cid=$(podman run -d --rm --pull=never --network none --read-only --cap-drop=all \
    --security-opt no-new-privileges --userns=keep-id --user "$uid:$gid" \
    -v "$tmp/data:/data" -v "$tmp/backups:/backups" \
    --tmpfs /tmp:rw,nodev,nosuid,noexec,mode=1777 "$1")
trap 'podman stop -t 3 "$cid" >/dev/null || true; rm -rf -- "$tmp"' EXIT
for _ in {1..30}; do
    if podman exec "$cid" node -e '
      const fs = require("node:fs")
      fetch("http://127.0.0.1:8787/health").then(r=>r.json()).then(s=>{
        if (!s.ok || s.version !== process.argv[1] || !process.getuid() ||
            !fs.statSync("/tmp/atc-setup.sock").isSocket() ||
            !fs.statSync("/data/atc.db").isFile()) process.exit(1)
        fs.accessSync("/backups", fs.constants.W_OK)
      }).catch(()=>process.exit(1))' "$version" 2>/dev/null; then
        echo "PASS coordinator $version on private loopback, SQLite, setup socket and backups"
        ATC_VAULT_IMAGE=$2 bash tests/tools-vault.sh
        exit
    fi
    sleep .5
done
echo 'Coordinator smoke failed' >&2
exit 1
