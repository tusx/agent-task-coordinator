#!/usr/bin/env bash
# All systemd and network operations are fakes. Never use the caller's home or bus.
set -euo pipefail
umask 077
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
export HOME="$temp/home" PATH="$temp/mock:/usr/bin:/bin" XDG_RUNTIME_DIR="$temp/runtime" DBUS_SESSION_BUS_ADDRESS="unix:path=$temp/no-bus"
unset XDG_CONFIG_HOME
mkdir "$HOME" "$temp/mock" "$temp/runtime"
export fixture="$temp" installer="$PWD/scripts/install-runner.sh"
unit=$HOME/.config/systemd/user/atc-device.service
bin=$HOME/.local/bin/atc-device
data=$HOME/.local/share/atc-device
cat > "$temp/mock/systemctl" <<'MOCK'
#!/bin/bash
set -eu
[[ $1 == --user ]]
echo "$*" >> "$fixture/calls"
unit=$HOME/.config/systemd/user/atc-device.service
case $2 in
    show)
        case $4 in
          --property=LoadState) if [[ -f $unit ]];then echo loaded;else echo not-found;fi ;;
          --property=FragmentPath) echo "$unit";;
          --property=ActiveState) cat "$fixture/state";;
          --property=MainPID) echo 0 ;;
          --property=UnitFileState) echo disabled ;;
          --property=DropInPaths|--property=Job) : ;;
          *) exit 19 ;;
        esac ;;
    enable) [[ $3 == --now && $4 == atc-device.service ]]; echo active > "$fixture/state" ;;
    daemon-reload|is-active) : ;;
    *) exit 20 ;;
esac
MOCK
cat > "$temp/mock/curl" <<'MOCK'
#!/bin/bash
while [[ $1 != -o ]]; do shift; done
[[ $3 == https://github.com/tusx/agent-task-coordinator/releases/download/v*/atc-device-linux-amd64 ]] || exit 1
cp "$fixture/payload" "$2"
MOCK
chmod 700 "$temp/mock/"*
[[ $(command -v systemctl) == "$temp/mock/systemctl" && $(command -v curl) == "$temp/mock/curl" ]]
echo inactive > "$temp/state"
payload() {
    cat > "$temp/payload" <<MOCK
#!/bin/bash
case \$1 in
version) echo "$1" ;;
pair) mkdir -p "\$HOME/.local/share/atc-device"; echo paired >> "\$fixture/paired"; echo private > "\$HOME/.local/share/atc-device/config.json" ;;
fetch) touch "\$fixture/fetched" ;;
*) exit 12 ;;
esac
MOCK
    sha=$(sha256sum < "$temp/payload" | cut -d' ' -f1)
}
reject() {
    if bash "$installer" "$@" > "$temp/out" 2>&1; then echo 'Unexpected success'; exit 1; fi
}
payload 1.2.0
export sha
bash "$installer" --dry-run --release 1.2.0 "$sha" >/dev/null
[[ ! -e $temp/calls && ! -e $HOME/.local ]]
reject --release 1.2.0 "${sha/??/ff}BAD"
reject --release 1.2.0 "$(printf '%064d' 0)"
[[ ! -e $bin && ! -e $unit ]]
mkdir -p "$HOME/.config/atc"
echo 'PATH=/opt/example:/usr/bin' > "$HOME/.config/atc/device.env"
# shellcheck disable=SC2016
script -qec 'bash "$installer" --release 1.2.0 "$sha"' /dev/null
[[ -f $temp/fetched && $("$bin" version) == 1.2.0 && -f $unit ]]
grep -Fxq 'ExecStart=%h/.local/bin/atc-device serve' "$unit"
echo profile > "$data/profiles.json"
sha256sum "$data/config.json" "$data/profiles.json" "$HOME/.config/atc/device.env" "$unit" > "$temp/before"
bash "$installer" --release 1.2.0 "$sha"
payload 1.3.0
reject --upgrade 1.3.0 "$sha"
reject --rollback
echo inactive > "$temp/state"
reject --upgrade 1.4.0 "$sha"
[[ $("$bin" version) == 1.2.0 ]]
bash "$installer" --upgrade 1.3.0 "$sha"
[[ $("$bin" version) == 1.3.0 ]]
bash "$installer" --rollback
[[ $("$bin" version) == 1.2.0 ]]
sha256sum --status -c "$temp/before"
[[ $(wc -l < "$temp/paired") == 1 && $(grep -c ' enable ' "$temp/calls") == 1 ]]
! grep -Eq ' (start|stop|restart|disable) ' "$temp/calls" || exit 1
[[ $(cat "$temp/state") == inactive ]]
echo tamper >> "$bin"
reject
echo foreign >> "$unit"
reject
[[ $(tail -1 "$unit") == foreign ]]
mv "$HOME" "$temp/saved"
mkdir "$HOME"
ln -s "$temp/saved/.local" "$HOME/.local"
reject
echo 'PASS installer, checksum refusal, idempotence, active refusal, upgrade, rollback and ownership'
