#!/usr/bin/env bash
# Install only the Linux ATC device. Never stop an existing service.
set -euo pipefail
umask 077
die() { printf '%s\n' "$*" >&2; exit 1; }
present() { [[ -e $1 || -L $1 ]]; }
digest() { sha256sum < "$1" | cut -d' ' -f1; }
safe() {
    local mode
    [[ -O $1 && ! -L $1 ]] || die "Unsafe owner or link: $1"
    mode=$(stat -c %a -- "$1")
    (( (8#$mode & ${2:-022}) == 0 )) || die "Unsafe permissions: $1"
}
file() {
    safe "$1" "${2:-022}"
    [[ -f $1 && $(stat -c %h -- "$1") == 1 ]] || die "Expected regular file: $1"
}
fetch() {
    curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 180 --retry 2 -o "$2" "$1"
}
repo=tusx/agent-task-coordinator
version=1.2.0
expected=b9a0f119453440e66c39557795eb5f162e581c25d25ba73c3f2d9d05fcfaf43f
mode=install
dry=false
if [[ ${1:-} == --dry-run ]]; then dry=true; shift; fi
case ${1:-} in
    --release|--upgrade)
        (( $# == 3 )) || die 'Expected VERSION SHA256'
        version=$2; expected=$3
        [[ $1 != --upgrade ]] || mode=upgrade
        [[ $expected =~ ^[0-9a-f]{64}$ ]] || die 'Expected a SHA-256 digest'
        shift 3 ;;
    --rollback) mode=rollback; shift ;;
esac
[[ $# == 0 && $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    die 'Usage: bash install-runner.sh [--dry-run] [--release VERSION SHA256 | --upgrade VERSION SHA256 | --rollback]'
[[ $EUID != 0 && $(uname -sm) == 'Linux x86_64' ]] || die 'Use a normal Linux amd64 account'
[[ $HOME == /* && -d $HOME && ${XDG_CONFIG_HOME:-$HOME/.config} == "$HOME/.config" ]] || die 'Use the standard user config directory'
export ATC_INSTANCE=atc
unit=atc-device.service
units=$HOME/.config/systemd/user
conf=$HOME/.config/atc
data=$HOME/.local/share/atc-device
store=$HOME/.local/share/atc-runner
bin=$HOME/.local/bin/atc-device
service=$units/$unit
for dir in "$HOME" "$HOME/.local" "$HOME/.local/bin" "$HOME/.local/share" "$HOME/.config" \
           "$HOME/.config/systemd" "$units" "$conf" "$data" "$store"; do
    if present "$dir"; then
        safe "$dir"
        [[ -d $dir ]] || die "Expected directory: $dir"
    fi
done
if present "$conf/device.env"; then file "$conf/device.env" 077; fi
if present "$data"; then safe "$data" 077; fi
if present "$data/config.json"; then file "$data/config.json" 077; fi
for conflict in "$service.d" "$conf/device-installed" "$bin.new"; do
    ! present "$conflict" || die 'Existing device setup or overrides found. Use its original maintenance procedure.'
done
render() {
    cat <<'UNIT'
# Managed by the ATC release runner
[Unit]
Description=ATC device for approved TUI profiles
After=network-online.target
[Service]
Type=simple
UMask=0077
Environment=ATC_INSTANCE=atc
Environment="PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin"
EnvironmentFile=-%h/.config/atc/device.env
ExecStart=%h/.local/bin/atc-device serve
Restart=on-failure
RestartSec=6
KillMode=control-group
TimeoutStopSec=15
[Install]
WantedBy=default.target
UNIT
}
ctl() { systemctl --user "$@"; }
property() { ctl show "$unit" --property="$1" --value; }
managed=false
if present "$service"; then
    file "$service"
    cmp -s "$service" <(render) || die 'Foreign or modified unit. Nothing replaced.'
    managed=true
fi
if $dry; then
    printf 'Dry run: %s %s, %s, managed=%s. No download or changes.\n' "$mode" "$version" "$service" "$managed"
    render
    exit
fi
# Serialize all installs for this account without creating a shared lock file.
exec 9<"$HOME"
flock -n 9 || die 'Another installation is running'
ctl is-active --quiet default.target
[[ -z $(property DropInPaths) ]] || die 'Inspect existing systemd overrides first'
if $managed; then
    [[ $(property FragmentPath) == "$service" ]] || die 'Unexpected loaded unit'
else
    [[ $(property LoadState) == not-found && $mode == install ]] || die 'Existing or unavailable unit'
fi
stopped() {
    [[ $(property ActiveState) == inactive && $(property MainPID) == 0 &&
       -z $(property Job) ]] || die 'Worker is not inactive. Finish work before maintenance.'
}
validate() {
    local id=$1
    [[ $id =~ ^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{64}$ ]] || die 'Invalid release pointer'
    file "$store/$id"
    [[ -x $store/$id && $(digest "$store/$id") == "${id#*-}" ]] || die 'Stored checksum mismatch'
}
current=
if present "$bin"; then
    [[ -L $bin ]] || die 'Existing binary preserved'
    current=$(readlink "$bin")
    [[ $current == "$store/${current##*/}" ]] || die 'Unexpected binary link'
    current=${current##*/}
    validate "$current"
elif $managed; then
    die 'Missing managed binary. Inspect before recovery.'
fi
if present "$store/previous"; then file "$store/previous"; fi
if [[ $mode == install && -n $current ]]; then
    [[ ${current%-*} == "$version" && ${current#*-} == "$expected" ]] || die 'Different release installed. Review --upgrade.'
    if $managed; then
        echo "Verified existing runner. State $(property ActiveState). No changes."
        exit
    fi
fi
stopped
if [[ $mode != install ]]; then
    [[ -n $current && $(property UnitFileState) == disabled ]] || die 'Disable the idle unit before maintenance.'
fi
if ! $managed && [[ -z $current ]] && present "$data"; then
    die 'Existing device data preserved. Do not pair again.'
fi
mkdir -p "$store" "$units" "$HOME/.local/bin"
tmp=$(mktemp -d "$store/.stage.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
if [[ $mode == rollback ]]; then
    file "$store/previous"
    target=$(cat "$store/previous")
    validate "$target"
elif [[ $mode == install && -n $current ]]; then
    target=$current
else
    fetch "https://github.com/$repo/releases/download/v$version/atc-device-linux-amd64" "$tmp/device"
    [[ $(digest "$tmp/device") == "$expected" ]] || die 'Release checksum mismatch'
    chmod 700 "$tmp/device"
    [[ $("$tmp/device" version) == "$version" ]] || die 'Wrong runner version'
    target=$version-$(digest "$tmp/device")
    if ! present "$store/$target"; then mv -Tn "$tmp/device" "$store/$target"; fi
    validate "$target"
fi
if [[ $current != "$target" ]]; then
    stopped
    if [[ -n $current ]]; then
        [[ $(readlink "$bin") == "$store/$current" ]] || die 'Runner changed'
        printf '%s\n' "$current" > "$tmp/previous"
        mv -Tf "$tmp/previous" "$store/previous"
        ln -s "$store/$target" "$tmp/next"
        mv -Tf "$tmp/next" "$bin"
    else
        ln -sT "$store/$target" "$bin"
    fi
fi
if [[ $mode != install ]]; then
    echo 'Verified runner selected. Unit remains disabled and stopped. Confirm matching coordinator before enabling.'
    exit
fi
if ! present "$data/config.json"; then
    [[ -t 0 ]] || die 'Resume in a terminal for private pairing'
    "$bin" pair
fi
file "$data/config.json" 077
if ! $managed; then
    staged_unit=$(mktemp "$units/.atc-device.XXXXXXXX")
    render > "$staged_unit"
    ln -T "$staged_unit" "$service"
    rm "$staged_unit"
    ctl daemon-reload
fi
[[ $(property FragmentPath) == "$service" && -z $(property DropInPaths) ]] || die 'Unexpected unit configuration'
stopped
ctl enable --now "$unit"
ctl is-active --quiet "$unit"
echo 'Runner started. Confirm the device in ATC. Approve only the intended profiles.'
"$bin" fetch
