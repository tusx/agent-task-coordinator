#!/bin/bash
source "$(dirname "$0")/common.sh"
component "${1:-}"
mkdir -p "$units" "$conf"
systemctl --user show-environment >/dev/null
if [[ $(loginctl show-user "$USER" -p Linger --value) != yes ]];then
 loginctl enable-linger "$USER" || { echo 'Enable user lingering to start services on boot.' >&2; exit 1; }
fi
if [[ $part != device ]];then
 if podman pod exists "$pod" || podman container exists "$pod-api" || [[ -e $units/$pod.service ]];then
 echo 'Coordinator already installed. Use scripts/update.sh or scripts/owner-code.sh.' >&2;exit 1
 fi
 port=${ATC_PORT:-}
 if [[ -z $port && -t 0 ]];then read -rp 'Host port [8787] > ' port;fi
 if [[ -z $port && -f $conf/port ]];then port=$(cat "$conf/port");fi
 port=${port:-8787}
 [[ $port =~ ^[1-9][0-9]{3,4}$ && $port -ge 1024 && $port -le 65535 ]] || { echo 'Use a port from 1024 to 65535.' >&2;exit 1; }
 if ss -Hln "sport = :$port" | grep -q .;then echo 'Port in use.' >&2;exit 1;fi
 backup_mount=$name-backups:/backups:U
 if [[ -n ${ATC_BACKUP_DIR:-} ]];then
 [[ $ATC_BACKUP_DIR == /* && $ATC_BACKUP_DIR != *:* && $ATC_BACKUP_DIR != *$'\n'* ]] || exit 1
 mkdir -p "$ATC_BACKUP_DIR"
 [[ -O $ATC_BACKUP_DIR && ! -L $ATC_BACKUP_DIR && $(stat -c %a "$ATC_BACKUP_DIR") == 700 ]] || { echo 'Choose a dedicated, private backup directory with permissions 0700.' >&2;exit 1; }
 backup_mount=$ATC_BACKUP_DIR:/backups
 elif [[ -f $conf/backup ]];then backup_mount=$(cat "$conf/backup");fi
 build_image
 "$root/scripts/setup-tools.sh"
 for v in "$name-data" "$name-backups";do
 if podman volume exists "$v";then
 [[ $(podman volume inspect --format '{{index .Labels "io.atc.instance"}}' "$v") == "$name" ]] || { echo "Volume conflict $v" >&2;exit 1; }
 else podman volume create --label "$label" "$v";fi
 done
 if podman network exists "$name-net";then echo 'Network conflict' >&2;exit 1;fi
 podman network create --label "$label" "$name-net"
 echo "$port" >"$conf/port";echo "$backup_mount" >"$conf/backup"
 podman pod create --name "$pod" --label "$label" --network "$name-net" --userns=keep-id -p "$port:8787"
 add_container
 container_service
 echo "ATC on port $port. Open http://localhost:$port or your trusted HTTPS URL. Enrollment pins that origin."
 code
fi
if [[ $part != containers ]];then
 if [[ -e $units/$name-device.service ]];then echo 'Device already installed.' >&2;exit 1;fi
 if [[ -e $bin && ! -f $conf/device-installed ]];then echo "Existing unmanaged binary $bin" >&2;exit 1;fi
 build_device
 touch "$conf/device-installed"
 if [[ ! -f $datadir/config.json ]];then
 echo 'Sign in, open Devices and select Pair device.'
 "$bin" pair
 fi
 device_service
 "$root/scripts/fetch-profiles.sh"
fi
