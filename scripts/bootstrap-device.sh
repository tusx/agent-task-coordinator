#!/bin/bash
# Debian 13 device only. Run the downloaded file from a login terminal.
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
die() { printf '%s\n' "$*" >&2; exit 1; }
(( EUID != 0 )) || die 'Run as your ordinary login user.'
[[ -t 0 ]] || die 'Use a local terminal or SSH with a PTY. Download to a file first.'
[[ -r /etc/os-release ]] || die 'Requires Debian 13 amd64.'
. /etc/os-release
[[ $ID == debian && $VERSION_ID == 13 && $(dpkg --print-architecture) == amd64 && $(uname -m) == x86_64 ]] ||
    die 'Requires Debian 13 amd64.'
[[ $# == 0 || ( $# == 1 && ( $1 == --with-gh || $1 == --resume ) ) ]] || die 'Usage: bash bootstrap-device.sh [--with-gh | --resume]'
[[ $HOME == /* && -d $HOME && -O $HOME ]] || die 'Use your own login home.'
dest=$HOME/agent-task-coordinator
unit=$HOME/.config/systemd/user/atc-device.service
# Do not inherit Git rewrites, Go overrides, access tokens or another ATC instance.
clean=(env -i HOME="$HOME" USER="$(id -un)" PATH="$PATH" TERM="${TERM:-dumb}"
       XDG_RUNTIME_DIR="/run/user/$EUID" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
       GIT_TERMINAL_PROMPT=0 GOENV=off GOTOOLCHAIN=local)
commit=5376b04ac18426cf1471f3f07cb5d2ec1adaed8f
tree=7926d62e2b6940cd9f5b6a966535bd7946cbb35a
bin=$HOME/.local/bin/atc-device
conf=$HOME/.config/atc
data=$HOME/.local/share/atc-device
marker=$conf/device-installed
config=$data/config.json
check='systemctl --user show atc-device.service -p LoadState -p ActiveState -p SubState -p Result -p UnitFileState'
present() { [[ -e $1 || -L $1 ]]; }
owned() {
    local mode
    [[ ! -L $1 && -O $1 && -r $1 ]] || return 1
    mode=$(stat -c %a -- "$1") || return 1
    (( (8#$mode & ${2:-022}) == 0 ))
}
directory() { [[ -d $1 && -x $1 ]] && owned "$1" "${2:-022}"; }
regular() { [[ -f $1 && $(stat -c %h -- "$1") == 1 ]] && owned "$1" "${2:-022}"; }
# Never run a checkout's hooks or clean filters to decide whether to trust it.
source_git() {
    "${clean[@]}" GIT_OPTIONAL_LOCKS=0 GIT_NO_REPLACE_OBJECTS=1 git -C "$dest" -c core.fsmonitor=false "$@"
}
verified_source() {
    local entries listing mode kind id file path
    directory "$dest" && directory "$dest/.git" || return 1
    [[ $(source_git rev-parse HEAD) == "$commit" &&
       $(source_git rev-parse HEAD^{tree}) == "$tree" ]] || return 1
    source_git diff-index --cached --quiet HEAD -- || return 1
    entries=$(find "$dest" -mindepth 1 -path "$dest/.git" -prune -o -printf x) || return 1
    # Verify every tracked file and directory, including the coordinator tree.
    listing=$(source_git ls-tree -rt HEAD) || return 1
    [[ ${#entries} == "$(printf '%s\n' "$listing" | wc -l)" ]] || return 1
    while read -r mode kind id file; do
        path=$dest/$file
        if [[ $kind == tree ]]; then directory "$path" || return 1; continue; fi
        [[ $kind == blob ]] || return 1
        regular "$path" || return 1
        [[ ( $mode == 100755 && -x $path ) || ( $mode == 100644 && ! -x $path ) ]] || return 1
        [[ $(source_git hash-object --no-filters -- "$path") == "$id" ]] || return 1
    done <<< "$listing"
}

for parent in "$HOME" "$HOME/.config" "$HOME/.config/systemd" "$HOME/.config/systemd/user" \
              "$HOME/.local" "$HOME/.local/bin" "$HOME/.local/share"; do
    if present "$parent" && ! directory "$parent"; then
        die "Setup skipped. Unsafe or inaccessible parent: $parent. Check ownership, links and permissions with namei -l on that path."
    fi
done

source_state=absent
if present "$dest"; then
    if ! command -v git >/dev/null; then source_state='unverified (Git missing)'
    elif verified_source 2>/dev/null; then source_state='clean pinned checkout'
    else source_state='unverified (wrong revision, modified, linked or unsafe)'
    fi
    echo "Source: $dest — $source_state"
fi
has_install() {
    local p
    for p in "$unit" "$unit.d" "$conf" "$bin" "$bin.new" "$data"; do
        if present "$p"; then return 0; fi
    done
    return 1
}
if has_install; then
    for path in "$unit" "$unit.d" "$conf" "$bin" "$bin.new" "$data"; do
        if [[ -L $path ]]; then echo "Link preserved: $path"
        elif present "$path"; then echo "Present: $path"; fi
    done
    state=$("${clean[@]}" systemctl --user is-active atc-device.service 2>/dev/null || :)
    case $state in active|inactive|failed|activating|deactivating|reloading) ;; *) state=unknown;; esac
    echo "Local service: $state. Next check: $check"
    conflict='Conflicting or unmanaged paths. Setup skipped. Check ownership and unit origin before making changes.'
    for path in "$unit.d" "$bin.new"; do
        if present "$path"; then die "$conflict"; fi
    done
    if present "$conf" && ! directory "$conf"; then die "$conflict"; fi
    if present "$data" && ! directory "$data" 077; then
        die 'Setup skipped. Private device directory unavailable or unsafe. Check namei -l ~/.local/share/atc-device. Do not re-pair.'
    fi
    managed=no
    if present "$marker"; then
        regular "$marker" || die "$conflict"
        managed=yes
    fi
    echo "Installation marker: $managed"
    if present "$bin"; then
        [[ $managed == yes && -x $bin && -s $bin ]] && regular "$bin" || die "$conflict"
    fi
    if present "$unit"; then
        # Exact unit generated by scripts/common.sh for the default instance.
        regular "$unit" && [[ $(sha256sum < "$unit") == b09f1fe2b0999f3c47eef1352c63b0dec49d66513741a96fc0c186e6bfdd4396* ]] || die "$conflict"
    fi
    if ! present "$config"; then
        if [[ $managed == yes && -x $bin && ! -e $unit ]]; then
            die 'Worker built, pairing incomplete. No config or service unit. Setup skipped. Check Devices for a pending claim before retrying. Do not re-pair automatically.'
        fi
        die 'Setup skipped. No local pairing config found. Partial install or unrelated paths. Check namei -l ~/.local/share/atc-device/config.json and confirm the device in ATC before any pairing.'
    fi
    regular "$config" 077 && [[ -s $config ]] ||
        die 'Setup skipped. Pairing config unavailable, empty, linked or unsafe. Check namei -l ~/.local/share/atc-device/config.json. Do not print it or re-pair.'
    echo 'Private pairing config present. Contents and server authorization were not checked.'
    [[ $managed == yes && -x $bin && -f $unit ]] ||
        die 'Partial installation. Setup skipped. Preserve pairing state and inspect the missing worker, marker or service unit.'
    case $state in
        active)
            fragment=$("${clean[@]}" systemctl --user show atc-device.service -p FragmentPath --value 2>/dev/null || :)
            [[ $fragment == "$unit" ]] || die 'Setup skipped. Active unit origin differs or cannot be checked. Run systemctl --user show atc-device.service -p FragmentPath.'
            echo 'ATC worker already installed; setup skipped'
            echo 'Local service active. Online status is unverified. Check Devices in the intended ATC coordinator for the matching device and last contact.'
            exit 0 ;;
        unknown) die 'Setup skipped. Cannot confirm the user service. Log in as the installing user and repeat the status check.' ;;
        *) die "Setup skipped. Pairing config present but service is $state. Review the service result and coordinator access before restarting. Do not re-pair." ;;
    esac
fi

resume=no
if [[ $source_state != absent ]]; then
    command -v git >/dev/null || die 'Setup skipped. Install Git with sudo apt-get install git and rerun to verify the existing source.'
    [[ $source_state == 'clean pinned checkout' ]] ||
        die 'Setup skipped. Existing source preserved. Check namei -l ~/agent-task-coordinator and review the checkout before continuing.'
    echo 'Source only. No local worker or pairing state found.'
    echo 'Resume uses temporary verified Go 1.27.5. A system Go installation is unnecessary.'
    [[ ${1:-} == --resume ]] || die 'Setup skipped. To install from this verified checkout, rerun the downloaded script with --resume (bash bootstrap-device.sh --resume).'
    resume=yes
elif [[ ${1:-} == --resume ]]; then
    die 'No checkout to resume. Run without --resume for a fresh installation.'
fi

"${clean[@]}" systemctl --user show-environment >/dev/null ||
    die 'Log into a systemd user session before running setup.'
load=$("${clean[@]}" systemctl --user show atc-device.service -p LoadState --value 2>/dev/null || :)
[[ $load == not-found ]] || die "Setup skipped. Cannot confirm absence of another unit. Check: $check"
packages=()
command -v git >/dev/null || packages+=(git)
command -v curl >/dev/null || packages+=(curl)
[[ -s /etc/ssl/certs/ca-certificates.crt ]] || packages+=(ca-certificates)
if [[ ${1:-} == --with-gh ]] && ! command -v gh >/dev/null; then packages+=(gh); fi
if (( ${#packages[@]} )); then
    echo "Using sudo for apt-get update and installation of: ${packages[*]}"
    command -v sudo >/dev/null || die "Ask an administrator to install: ${packages[*]}"
    sudo apt-get update
    sudo apt-get install --no-install-recommends "${packages[@]}"
fi

digest=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
scratch=$(mktemp -d "$HOME/.atc-bootstrap.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cd "$scratch"
echo 'Downloading and verifying temporary Go 1.27.5 for linux/amd64.'
"${clean[@]}" curl -q --proto '=https' --proto-redir '=https' -fsSL --retry 2 \
    https://go.dev/dl/go1.27.5.linux-amd64.tar.gz -o go.tar.gz || die "Go download failed. Check HTTPS access to go.dev."
echo "$digest  go.tar.gz" | sha256sum -c - || die "Go archive verification failed."
tar xzf go.tar.gz
clean+=(PATH="$scratch/go/bin:$PATH")
[[ $("${clean[@]}" go version) == 'go version go1.27.5 linux/amd64' ]] || die 'Unexpected Go version.'
if [[ $resume == yes ]]; then
    cd "$dest"
else
    "${clean[@]}" git clone --no-checkout --no-tags https://github.com/tusx/agent-task-coordinator.git source || die "Git clone failed. Check GitHub HTTPS access."
    cd source
    "${clean[@]}" git checkout --detach "$commit"
    [[ $("${clean[@]}" git rev-parse HEAD) == "$commit" &&
       $("${clean[@]}" git rev-parse HEAD^{tree}) == "$tree" ]] || die 'Unexpected source revision.'
    status=$("${clean[@]}" git status --porcelain --untracked-files=all)
    [[ -z $status && -x ./scripts/setup.sh ]] || die 'Unexpected checkout contents.'
fi
echo "Verified ATC $commit, version $(cat VERSION)."
(cd device && "${clean[@]}" go mod download && "${clean[@]}" go mod verify) || die "Go module download or verification failed. Check Go proxy access."
if has_install; then die 'Installation paths appeared during preparation. Setup skipped.'; fi
if [[ $resume == yes ]]; then
    verified_source 2>/dev/null || die 'Checkout changed during preparation. Setup skipped.'
else
    cd "$scratch"
    mv -Tn source "$dest"
    [[ ! -e source ]] || die 'Destination appeared during setup. No existing source replaced.'
    cd "$dest"
fi
echo 'Use trusted HTTPS. Approve only the matching device and intended profiles.'
echo 'Stock ATC supports remote terminal access. Setup may enable user lingering.'
echo 'Codex installation and private browser sign-in are separate.'
if ! "${clean[@]}" ./scripts/setup.sh device; then
    echo "Setup incomplete. Preserved $dest and any pairing state." >&2
    echo 'Check systemctl --user is-active atc-device.service. If paired and running, use ./scripts/fetch-profiles.sh from that checkout.' >&2
    echo 'If no unit was created, inspect the partial install before retrying ./scripts/setup.sh device with Go 1.27.5 available.' >&2
    exit 1
fi
