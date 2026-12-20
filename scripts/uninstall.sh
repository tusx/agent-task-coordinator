#!/bin/bash
source "$(dirname "$0")/common.sh"
component "${1:-}"
function clear_unit(){
 if [[ -e $units/$1.service ]];then
 owned "$1" || { echo 'Unrecognized service. Stopping uninstall.' >&2;exit 1; }
 systemctl --user disable --now "$1.service"
 rm -- "$units/$1.service"
 systemctl --user daemon-reload
 fi
}
if [[ $part != containers ]];then
 clear_unit "$name-device"
 if [[ -f $conf/device-installed ]];then rm -f -- "$bin" "$conf/device-installed";fi
fi
if [[ $part != device ]];then
 clear_unit "$pod"
 clear_unit "$name-browser"
 clear_unit "$name-vault"
 if podman pod exists "$pod";then
 [[ $(podman pod inspect "$pod" --format '{{index .Labels "io.atc.instance"}}') == "$name" ]] || exit 1
 podman pod rm "$pod"
 fi
 if podman network exists "$name-net";then
 [[ $(podman network inspect "$name-net" --format '{{index .Labels "io.atc.instance"}}') == "$name" ]] || exit 1
 podman network rm "$name-net"
 fi
fi
if [[ ${2:-} == --purge ]];then
 read -rp "To delete local $part data, credentials and managed backups type DELETE $name > " answer
 [[ $answer == "DELETE $name" ]] || { echo 'Data retained.';exit 1; }
 if [[ $part != device ]];then
 for v in "$name-data" "$name-backups" "$name-vault-data";do
 if podman volume exists "$v";then
 [[ $(podman volume inspect --format '{{index .Labels "io.atc.instance"}}' "$v") == "$name" ]] || exit 1
 podman volume rm "$v"
 fi
 done
 rm -f "$conf/port" "$conf/backup"
 echo 'External backup directories are always preserved.'
 fi
 if [[ $part != containers ]];then
 rm -rf -- "$datadir"
 rm -f "$conf/device.env"
 fi
 rmdir "$conf" 2>/dev/null || true
else
 echo 'Data, settings, backups and device configuration retained.'
fi
