#!/bin/bash
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
name=${ATC_INSTANCE:-atc}
[[ $name =~ ^atc(-[a-z0-9]{1,24})?$ && $EUID != 0 ]] || { echo 'Use a normal Linux account and a valid ATC instance.' >&2; exit 1; }
release=$(cat "$root/VERSION")
[[ $release =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
units=$HOME/.config/systemd/user
conf=$HOME/.config/$name
bin=$HOME/.local/bin/$name-device
datadir=$HOME/.local/share/$name-device
pod=$name-coordinator
image=localhost/atc-coordinator:$release
label=io.atc.instance=$name
repo=''
remote=''
if [[ $(git -C "$root" rev-parse --show-toplevel 2>/dev/null || true) == "$root" ]];then
 remote=$(git -C "$root" remote get-url origin 2>/dev/null || true)
fi
if [[ $remote =~ ^(https://github.com/|git@github.com:)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$ ]];then repo=${BASH_REMATCH[2]%.git};fi
function component(){
 part=${1:-}
 if [[ -z $part ]];then read -rp 'Main ATC Setup (main), Device Setup (device), or both > ' part;fi
 case "$part" in main) part=containers ;; containers|device|both) ;; *) echo 'Choose main, device or both.' >&2;exit 2;;esac
}
function ready(){
 for i in {1..45};do
 if curl -fsS --max-time 2 --noproxy '*' "http://127.0.0.1:$port/health" 2>/dev/null |grep -Fq '"ok":true';then return;fi
 sleep 1
 done
 echo "Check systemctl --user status $pod.service" >&2;return 1
}
function build_image(){
 podman build --format docker --pull=missing -t "$image" "$root/coordinator"
}
function build_device(){
 if ! command -v go >/dev/null;then
  local local_go="$HOME/.local/share/atc-dev/go1.27.5/bin"
  if [[ -x $local_go/go && -O $local_go/go ]];then export PATH="$local_go:$PATH";else echo 'Install Go 1.27.5 or newer to build the device.' >&2;return 1;fi
 fi
 mkdir -p "$HOME/.local/bin"
 (cd "$root/device"; CGO_ENABLED=0 go build -buildvcs=false -mod=readonly -trimpath -o "$bin.new" .)
 mv -f "$bin.new" "$bin"
}
function owned(){
 [[ -f "$units/$1.service" ]] && grep -qxF "# Managed by ATC $name" "$units/$1.service"
}
function add_container(){
 podman create --name "$pod-api" --pod "$pod" --label "$label" --user "$(id -u):$(id -g)" \
 --read-only --tmpfs /tmp:rw,nodev,nosuid,noexec,size=32m,mode=1777 --cap-drop=all --security-opt no-new-privileges \
 -v "$HOME/.local/share/$name-tools/run:/run/atc-tools:ro" -v "$name-data:/data:U" -v "$backup_mount" --env "ATC_RELEASE_REPO=$repo" "$image"
}
function container_service(){
 cat > "$units/$pod.service" <<EOF
# Managed by ATC $name
[Unit]
Description=ATC coordinator
After=network-online.target
[Service]
Type=simple
ExecStartPre=/usr/bin/podman pod start $pod
ExecStart=/usr/bin/podman wait $pod-api
ExecStop=/usr/bin/podman pod stop -t 15 $pod
TimeoutStopSec=45
Restart=always
RestartSec=5
[Install]
WantedBy=default.target
EOF
 systemctl --user daemon-reload
 systemctl --user enable --now "$pod.service"
 ready
}
function device_service(){
 cat > "$units/$name-device.service" <<EOF
# Managed by ATC $name
[Unit]
Description=ATC device
After=network-online.target
[Service]
Type=simple
UMask=0077
Environment=ATC_INSTANCE=$name
EnvironmentFile=-%h/.config/$name/device.env
ExecStart=%h/.local/bin/$name-device serve
Restart=on-failure
RestartSec=6
KillMode=control-group
TimeoutStopSec=15
[Install]
WantedBy=default.target
EOF
 systemctl --user daemon-reload
 systemctl --user enable --now "$name-device.service"
}
function settings(){
 port=$(cat "$conf/port")
 backup_mount=$(cat "$conf/backup")
}
function code(){
 if [[ -t 1 ]];then podman exec "$pod-api" node --experimental-strip-types issue.ts
 else echo 'From a local terminal run scripts/owner-code.sh to get the setup code.';fi
}
export ATC_INSTANCE="$name"
