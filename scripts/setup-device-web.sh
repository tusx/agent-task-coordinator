#!/bin/bash
# Same-host pairing: a local ticket travels directly from Podman to the worker over stdin.
source "$(dirname "$0")/common.sh"
[[ $# = 2 && $2 =~ ^(codex|claude)$ ]] || { echo 'Usage: scripts/setup-device-web.sh "Device name" codex|claude' >&2; exit 2; }
owned "$pod" && podman container exists "$pod-api"
[[ ! -e $units/$name-device.service && ! -f $datadir/config.json ]] || { echo 'The worker already exists; no changes made.' >&2; exit 1; }
[[ ! -e $bin || -f $conf/device-installed ]] || { echo 'Existing unmanaged worker binary.' >&2; exit 1; }
command -v "$2" >/dev/null
[[ $(loginctl show-user "$USER" -p Linger --value) == yes ]] || loginctl enable-linger "$USER"
settings
[[ $port == 8787 ]] || { echo 'This same-host flow currently requires loopback port 8787.' >&2; exit 1; }
mkdir -p "$units" "$conf"
build_device
touch "$conf/device-installed"
arch=$(uname -m)
case "$arch" in x86_64) arch=amd64;; aarch64) arch=arm64;; esac
podman exec "$pod-api" node --experimental-strip-types issue-worker.ts "$1" "linux/$arch" "$2" "$2" |
  "$bin" pair-web http://127.0.0.1:8787
device_service
echo 'Approve the exact requested profile in ATC, then run the local worker fetch-web command.'
