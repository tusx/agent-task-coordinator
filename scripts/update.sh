#!/bin/bash
source "$(dirname "$0")/common.sh"
cd "$root"
if [[ -n $remote ]];then
 latest=$(git ls-remote --exit-code --refs --tags origin 'v*' | awk -F/ '{print $NF}' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
 [[ -n $latest ]] || { echo 'No stable release tag found.' >&2;exit 1; }
 git fetch --no-tags origin "refs/tags/$latest:refs/tags/$latest"
 if [[ $(git rev-parse HEAD) != "$(git rev-parse "$latest^{commit}")" ]];then
 [[ -z $(git status --porcelain) ]] || { echo 'Keep your local work safe. Commit or stash it first.' >&2;exit 1; }
 git merge --ff-only "$latest"
 [[ $(git rev-parse HEAD) == "$(git rev-parse "$latest^{commit}")" ]] || { echo 'Local history differs from the release. No services changed.' >&2;exit 1; }
 echo "Repository updated to $latest. Review release notes and rerun scripts/update.sh."
 exit 0
 fi
else
 echo "Local-only checkout. No origin to check. Rebuilding checked-out $release."
fi
component "${1:-}"
if [[ $part != device ]];then
 owned "$pod" && podman pod exists "$pod" && podman container exists "$pod-api" || { echo 'Coordinator is not installed.' >&2;exit 1; }
 settings
fi
if [[ $part != containers ]];then
 owned "$name-device" && [[ -x $bin ]] || { echo 'Device is not installed.' >&2;exit 1; }
fi
if [[ $part != device ]];then
 build_image
 "$root/scripts/setup-tools.sh"
 systemctl --user stop "$pod.service"
 podman rename "$pod-api" "$pod-previous"
 # A stopped container in the same pod must not be started with the replacement.
 if ! add_container || ! podman start "$pod-api" || ! ready;then
 podman rm -f "$pod-api" || true
 podman rename "$pod-previous" "$pod-api"
 systemctl --user start "$pod.service"
 echo 'Coordinator replacement failed, previous container restored.' >&2
 exit 1
 fi
 podman rm "$pod-previous"
 container_service
fi
if [[ $part != containers ]];then
 build_device
 device_service
 systemctl --user restart "$name-device.service"
fi
echo "Installed ATC $release ($part)."
