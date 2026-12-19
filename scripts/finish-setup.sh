#!/bin/bash
# Continue a staged host installation from an interactive local terminal.
source "$(dirname "$0")/common.sh"
owned "$pod" || { echo 'Run scripts/setup.sh first.' >&2; exit 1; }
[[ -t 0 && -t 1 ]] || { echo 'Use a local interactive terminal.' >&2;exit 1; }
settings
ready
printf 'Choose your lasting address before enrollment. Local access is http://localhost:%s\n' "$port"
echo 'For an external coordinator, configure your trusted HTTPS proxy first and enroll from that address.'
code
echo 'Register your authenticator in the browser. You can also pair a different Linux device later.'
if ! owned "$name-device";then
 read -rp 'Install a worker service on this computer? [y/N] ' choice
 if [[ $choice == y ]];then "$root/scripts/setup.sh" device;fi
fi
printf 'Open Coordinators in ATC. Add the displayed /mcp URL to your client with OAuth and dynamic registration.\n'
