#!/bin/bash
# Main ATC setup only. No worker-only installation starts a vault or browser.
source "$(dirname "$0")/common.sh"
tools_root="$HOME/.local/share/$name-tools"
mkdir -p "$tools_root"/{browser,run/vault,run/public} "$units" "$conf"
chmod 700 "$tools_root" "$tools_root/run" "$tools_root"/run/*
node=$(command -v node || true)
if [[ -x $HOME/.local/share/atc-dev/node22/node_modules/.bin/node ]]; then node=$HOME/.local/share/atc-dev/node22/node_modules/.bin/node; fi
"$node" -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)' || { echo 'Install Node 22 or later.' >&2; exit 1; }
for u in "$name-vault" "$name-browser";do
  if [[ -e $units/$u.service ]];then owned "$u" || { echo "Unmanaged unit $u" >&2;exit 1; };fi
done
if podman container exists "$name-vault";then
  [[ $(podman inspect "$name-vault" --format '{{index .Config.Labels "io.atc.instance"}}') == "$name" ]] || exit 1
fi
if podman volume exists "$name-vault-data";then
  [[ $(podman volume inspect "$name-vault-data" --format '{{index .Labels "io.atc.instance"}}') == "$name" ]] || exit 1
else
  podman volume create --label "$label" "$name-vault-data"
fi
podman build --pull=missing -t "localhost/$name-vault:$release" "$root/integrations/vault"
install -m 600 "$root/integrations/camofox/"{package.json,package-lock.json,service.mjs} "$tools_root/browser/"
(
  cd "$tools_root/browser"
  export PATH="$(dirname "$node"):$PATH"
  npm ci --ignore-scripts --no-fund --no-audit
  "$node" node_modules/@askjo/camofox-browser/postinstall.js
)
exe="$HOME/.cache/camoufox/camoufox-bin"
[[ -x $exe ]] || { echo 'Camoufox runtime unavailable.' >&2; exit 1; }
port=${ATC_CAMOFOX_PORT:-19478}
[[ $port =~ ^[1-9][0-9]{3,4}$ && $port -le 65535 ]] || exit 1
cat > "$units/$name-vault.service" <<EOF
# Managed by ATC $name
[Unit]
Description=ATC KeePass vault
[Service]
UMask=0077
ExecStart=/usr/bin/podman run --rm --replace --name $name-vault --label $label --network=none --read-only --cap-drop=all --security-opt no-new-privileges --memory=768m --pids-limit=48 --userns=keep-id --user $(id -u):$(id -g) -v $name-vault-data:/vault:U -v %h/.local/share/$name-tools/run/vault:/run/atc-tools localhost/$name-vault:$release
ExecStop=-/usr/bin/podman stop -t 5 $name-vault
Restart=on-failure
RestartSec=6
[Install]
WantedBy=default.target
EOF
cat > "$units/$name-browser.service" <<EOF
# Managed by ATC $name
[Unit]
Description=ATC public browser MCP adapter
After=network-online.target
[Service]
UMask=0077
Environment="ATC_RUN=$tools_root/run/public" "CAMOUFOX_EXECUTABLE=$exe" "ATC_CAMOFOX_PORT=$port"
EnvironmentFile=-%h/.config/$name/telegram.env
WorkingDirectory=$tools_root/browser
ExecStart="$node" service.mjs
Restart=on-failure
RestartSec=8
NoNewPrivileges=true
[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable "$name-vault.service" "$name-browser.service"
systemctl --user restart "$name-vault.service" "$name-browser.service"
for n in {1..40};do
  if [[ -S $tools_root/run/vault/vault.sock && -S $tools_root/run/public/browser.sock ]] &&
    curl --silent --fail --unix-socket "$tools_root/run/vault/vault.sock" -d '{"op":"list"}' http://localhost/ >/dev/null;then
    echo 'ATC tool services ready. Open Tools in ATC to enroll.'
    exit 0
  fi
  sleep .5
done
echo 'Check ATC vault and browser user units.' >&2
exit 1
