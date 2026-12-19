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
[[ $# == 0 || ( $# == 1 && $1 == --with-gh ) ]] || die 'Usage: bash bootstrap-device.sh [--with-gh]'
[[ $HOME == /* && -d $HOME && -O $HOME ]] || die 'Use your own login home.'
dest=$HOME/agent-task-coordinator
unit=$HOME/.config/systemd/user/atc-device.service
for path in "$dest" "$unit" "$unit.d" "$HOME/.config/atc" "$HOME/.local/bin/atc-device" \
            "$HOME/.local/bin/atc-device.new" "$HOME/.local/share/atc-device"; do
    [[ ! -e $path && ! -L $path ]] || die "Existing path preserved: $path. Inspect before continuing. For a paired installation use scripts/fetch-profiles.sh from the reviewed checkout."
done

# Do not inherit Git rewrites, Go overrides, access tokens or another ATC instance.
clean=(env -i HOME="$HOME" USER="$(id -un)" PATH="$PATH" TERM="${TERM:-dumb}"
       XDG_RUNTIME_DIR="/run/user/$EUID" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
       GIT_TERMINAL_PROMPT=0 GOENV=off GOTOOLCHAIN=local)
"${clean[@]}" systemctl --user show-environment >/dev/null ||
    die 'Log into a systemd user session before running setup.'
packages=()
command -v git >/dev/null || packages+=(git)
command -v curl >/dev/null || packages+=(curl)
[[ -s /etc/ssl/certs/ca-certificates.crt ]] || packages+=(ca-certificates)
if [[ $# == 1 ]] && ! command -v gh >/dev/null; then packages+=(gh); fi
if (( ${#packages[@]} )); then
    echo "Using sudo for apt-get update and installation of: ${packages[*]}"
    command -v sudo >/dev/null || die "Ask an administrator to install: ${packages[*]}"
    sudo apt-get update
    sudo apt-get install --no-install-recommends "${packages[@]}"
fi

commit=c23e576a047a21b115e1d9c5761d41b162fed12d
tree=b66cee0cd2765e90f0998a69316a5f5982516f85
digest=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
scratch=$(mktemp -d "$HOME/.atc-bootstrap.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
cd "$scratch"
echo 'Downloading and verifying temporary Go 1.27.5 for linux/amd64.'
"${clean[@]}" curl -q --proto '=https' --proto-redir '=https' -fsSL --retry 2 \
    https://go.dev/dl/go1.27.5.linux-amd64.tar.gz -o go.tar.gz
echo "$digest  go.tar.gz" | sha256sum -c -
tar xzf go.tar.gz
clean+=(PATH="$scratch/go/bin:$PATH")
[[ $("${clean[@]}" go version) == 'go version go1.27.5 linux/amd64' ]] || die 'Unexpected Go version.'
"${clean[@]}" git clone --no-checkout --no-tags https://github.com/tusx/agent-task-coordinator.git source
cd source
"${clean[@]}" git checkout --detach "$commit"
[[ $("${clean[@]}" git rev-parse HEAD) == "$commit" &&
   $("${clean[@]}" git rev-parse HEAD^{tree}) == "$tree" ]] || die 'Unexpected source revision.'
status=$("${clean[@]}" git status --porcelain --untracked-files=all)
[[ -z $status && -x ./scripts/setup.sh ]] || die 'Unexpected checkout contents.'
echo "Verified ATC $commit, version $(cat VERSION)."
(cd device && "${clean[@]}" go mod download && "${clean[@]}" go mod verify)
cd "$scratch"
mv -Tn source "$dest"
[[ ! -e source ]] || die 'Destination appeared during setup. No existing source replaced.'
cd "$dest"
echo 'Use trusted HTTPS. Approve only the matching device and intended profiles.'
echo 'Stock ATC supports remote terminal access. Setup may enable user lingering.'
echo 'Codex installation and private browser sign-in are separate.'
if ! "${clean[@]}" ./scripts/setup.sh device; then
    echo "Setup incomplete. Preserved $dest and any pairing state." >&2
    echo 'Check systemctl --user status atc-device.service. If paired and running, use ./scripts/fetch-profiles.sh from that checkout.' >&2
    echo 'If no unit was created, inspect the partial install before retrying ./scripts/setup.sh device with Go 1.27.5 available.' >&2
    exit 1
fi
