## ATC {{tag}} · Linux amd64

{{summary}}

**Previous stable release** [{{previous}}]({{url}}/releases/tag/{{previous}}) · [Compare all changes]({{url}}/compare/{{previous}}...{{tag}}) · [Source]({{url}}/tree/{{sha}})

## Changes

{{changes}}

{{direct}}

## Validation and known limitations

{{validation}}

<!-- Before publishing, add the specific user-facing impact, breaking changes, migration steps, known issues and any additional test results. Remove this comment. -->

## Packages

| Component | Verified reference or SHA-256 |
| --- | --- |
| Coordinator | `ghcr.io/tusx/atc-coordinator@{{coordinator}}` |
| Isolated vault | `ghcr.io/tusx/atc-vault@{{vault}}` |
| `atc-device-linux-amd64` | `{{worker}}` |
| `install-runner.sh` | `{{installer}}` |

Download [SHA256SUMS]({{url}}/releases/download/{{tag}}/SHA256SUMS) with the worker and installer. Run `sha256sum -c SHA256SUMS` in that directory. The host browser and provider CLIs are separate installations.

### New worker installation

Use a normal Linux amd64 account with a systemd user session. Review the [installation instructions]({{url}}/blob/{{tag}}/docs/RELEASES.md) first. Enter pairing and authenticator codes only at the local prompts.

~~~bash
(set -eu; d=$(mktemp -d); trap 'rm -rf -- "$d"' EXIT; cd "$d"; curl -qfsSL --proto '=https' --proto-redir '=https' {{url}}/releases/download/{{tag}}/install-runner.sh -o install-runner.sh; echo '{{installer}}  install-runner.sh' | sha256sum -c -; bash install-runner.sh --release {{version}} {{worker}})
~~~

### Upgrade and rollback

- Wait for workers and queues to be idle. Back up the coordinator, encryption key and configuration. Keep the previous image digests and verified worker binary.
- Upgrade the coordinator and device together to {{tag}}. Confirm health, the original device identity and the loaded profile versions before resuming assignments.
- If checks fail, keep work paused. Check data compatibility before returning to the last working image and matching worker. Preserve pairing, profiles, journal and current authorizations. Follow the [rollback procedure]({{url}}/blob/{{tag}}/docs/RELEASES.md#maintenance-and-rollback).
