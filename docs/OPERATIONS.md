# ATC operations

## Prepare the machines

Use a dedicated, unprivileged Linux account. Debian 13.8 amd64 is the tested reference with Podman 5.4.2, systemd 257 and Go 1.27.5. The image uses Node 22 Alpine, tested with Node 22.23.4. The browser service needs Node 22.23.4 or newer, npm, Xvfb and browser libraries. See [Tool setup](TOOLS.md). Tested CLI versions are Claude Code 2.1.285 and Codex CLI 0.178.0. Earlier versions of these operations are unverified.

Install Git, Bash, curl, iproute2, rootless Podman and a working systemd user session on the coordinator host. The device needs Go 1.27.5 or later on PATH for the build, the worker CLIs you intend to run, and a systemd user session. Ensure the user has a subordinate UID and GID range for rootless Podman. Check readiness with these commands.

```bash
podman info --format '{{.Host.Security.Rootless}}'
systemctl --user is-active default.target
loginctl show-user "$USER" -p Linger
```

The first two should return `true` and `active`. Setup requests user lingering if necessary so services can start at boot without interactive login. This account-wide setting is preserved on removal. The first build needs access to the container registry, npm and the Go module proxy or matching caches.

## Network and installation

ATC uses a dedicated rootless Podman network, pod and data and backup volumes. Port 8787 is published on all interfaces by default. Use a host firewall or private network. Keep direct traffic away from untrusted networks. For remote access, terminate TLS at your own trusted reverse proxy, preserve the external Host header including any nonstandard port, overwrite X-Forwarded-Proto with https and forward WebSocket upgrades, request bodies, authorization headers, cookies, status codes and redirects. Route the entire origin, including discovery paths, to ATC without a path prefix. Disable request-body, query and authorization logging at the proxy. Allow uploads large enough for your archives. An extra browser login wall on the discovery and OAuth routes can block AI clients. TLS and DNS are operator-managed.

Run from the checkout. These examples show independent installations.

```bash
./scripts/setup.sh containers
./scripts/owner-code.sh
./scripts/setup.sh device
```

The first command prints a code in a local terminal. The second issues a fresh code if needed. It invalidates the earlier code. Use the third only on each worker device. For a combined deployment run `./scripts/setup.sh both` instead. To choose a port and an external backup directory at install time use the following form. The directory must be dedicated, owned by you, private (0700) and on a trusted filesystem. Never point this setting at a general data directory.

```bash
ATC_PORT=9876 ATC_BACKUP_DIR="$HOME/atc-archives" ./scripts/setup.sh containers
```

The local enrollment origin can be http://localhost plus the published port. For an internet-based client, first arrange the lasting HTTPS origin and enroll from it. Do not use a temporary URL for owner enrollment. Local and remote coordinator clients must use the enrolled origin. The device may use a trusted private route. Plain HTTP exposes device credentials in transit. Prefer HTTPS for all remote machines.

Open the owner UI and follow [the first-run steps](../README.md). The first device to connect and first active profile become defaults. Change them under **Devices** and **Settings**. With **Ask me** enabled, leave tasks unassigned and choose the device yourself. A default offline device keeps its own queue.

## Worker credentials

The systemd service runs as the setup user. Use the CLI's normal login on that device. It does not source interactive shell startup files. The device only passes the profile's named environment variables plus core user and runtime variables. Existing CLI accounts, local permissions, usage limits and costs still apply. Each profile's model list starts empty to avoid implying an account has particular model access. The CLI then uses its own configured default. Add exact model IDs to restrict the choices. Configure device defaults in the Devices view.

If an API-backed CLI needs environment variables, use a private file at `~/.config/atc/device.env`, with directory mode 0700 and file mode 0600. Use simple NAME=value entries supported by systemd. Avoid shell commands, substitutions and export prefixes. Restart the device after changing it. Never store keys in profile arguments, a task, the repository, or a coordinator message. For [DeepSeek with Claude Code](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/), the profile can forward ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY and ANTHROPIC_MODEL. Match the provider key to the provider HTTPS endpoint. Set a provider spending limit separately. The development test guard is not a production billing control.

```bash
systemctl --user restart atc-device.service
./scripts/fetch-profiles.sh
```

In **WAP → Edit → Worker and task defaults**, set the exact provider model ID, including version and class where applicable. **Allow overrides** keeps normal model questions. **Skip the model question** tells coordinators and workers to use the resolved configuration without prompting. **Enforce** requires a model and also locks any configured speed and reasoning effort. ATC rejects conflicting requests before dispatch. Provider availability still depends on the CLI and account.

Use `list_profiles` to inspect `task_defaults`, `launch_defaults`, `model_policy` and each device’s effective `capabilities.defaults` and `locked` values. Omit fields to inherit them. For unlocked launch settings the order is explicit task choice, device, profile, harness. Codex devices advertising `service_tiers` support `service_tier` values `standard` and `fast`. Specify `network_access=true` explicitly on each full-access task. Custom choices merge by key.

Creation uses the selected or auto-selected profile’s priority, mode, folder and creation flag. Subtasks inherit their parent’s mode and folder and require explicit folder creation. Assigning an existing task preserves its creation fields. Launch defaults resolve again at dispatch. Resuming keeps the original run options and requires the same profile version. Clear saved values and save a new profile version to restore inheritance.

Review executable, individual arguments, environment names, limits and models in **WAP** before activation. The terminal shows name and version only. Creation or edits require fresh TOTP. New activation always requires a fresh device-side TOTP. Wait for the next authenticator period between operations. After editing a previously activated profile, confirm the new version manually on each device. A disabled, deleted, stale or unloaded profile cannot receive new tasks. Refetch to remove deleted local copies without cancelling running tasks.

Arguments are passed directly to the configured executable. In custom profiles, use separate entries such as `{prompt}`, `{model}`, `{session_id}` and `{working_dir}`. Use `{bridge}` for the local Unix socket in a custom adapter. For official adapters that placeholder installs the service's local stdio MCP bridge, and the profile authorizes only the ATC bridge tools for noninteractive reporting. The configured CLI handles other approvals. The native Claude plan gate uses a structured result followed by explicit approval. Codex plan mode is prompt-driven. Bridge-enabled workers must finish through report_complete or report_failure. Plain output from a custom process without the bridge is treated as a report. Verification remains a separate human decision.

## Connect your AI coordinator

Choose Streamable HTTP, the exact URL from **Coordinators**, OAuth with dynamic client registration and PKCE S256. Ask for `atc:read` or `atc:read atc:write`. A read-only grant can mark only its own notification receipts. Choose full only after checking the displayed client and callback. A label alone does not determine authority. Revoke any erroneous grant and authorize again. Clients need to support refresh-token rotation. Access tokens expire in five minutes. The grant expires after 90 days.

For a local Codex client, use the following from a terminal. Replace the URL if the owner was registered elsewhere. The add command may open login immediately. Use the login command separately when needed.

```bash
codex mcp add atc --url http://localhost:8787/mcp
codex mcp login atc --scopes atc:read,atc:write --oauth-client-registration dcr
```

For a hosted ChatGPT connector, create an app in a workspace that supports custom MCP integrations. Supply the HTTPS URL, leave static client credentials empty and complete OAuth in your owner browser. Confirm the callback carefully. In a new chat select the app and ask for list_devices and list_profiles. The development connections and their old tunnel addresses do not connect to this installation.

Ask the coordinator to poll get_task and list_notifications. When ATC returns a question batch, relay the numbered questions to the person and use answer_questions with question IDs. Partial answers persist. A plan gate requires Approve or Revise. For a running noninteractive official CLI, extra input interrupts and resumes the same session. For custom processes, input goes to stdin. Request logs only when needed. Log requests arrive asynchronously as progress. Files stay on the device.

## Health and routine operation

```bash
curl -fsS http://localhost:8787/health
systemctl --user status atc-coordinator.service atc-device.service
systemctl --user restart atc-coordinator.service
systemctl --user restart atc-device.service
```

Use commands for installed components only. Restarting the worker disrupts live jobs. Pause or finish work first. Check device last seen and service version in **Devices**. Download redacted diagnostics from there. The journal contains fixed operational messages. Do not publicly share raw logs. If a profile appears unavailable, check the installed executable on the service PATH, version, active profile, advertised model and most recent fetch. An offline or revoked device cannot be replaced silently. For re-pairing, revoke the previous entry, stop the service and retain a secure private copy of its device state before moving it aside and pairing anew. The user unit and binary are separate from the Podman coordinator.

## Backup and recovery

Use **Backups → Create backup → Download**. Reauthenticate before export. Each ZIP is unencrypted and includes credentials, logical SQLite state and a recovery key. Protect archives as carefully as the live database. Verify the download using `sha256sum` against the displayed digest. ZIP entry checksums detect corruption but do not establish trust. Restore only a known-good file. Requests and archives are bounded. The current export supports snapshots below 96 MiB. Monitor task and log growth and back up early. Automatic backups are off by default. When enabled, the daily check retains five automatic backups by default and never rotates manual backups.

1. Finish running tasks. Back up the current target before replacing anything.
2. On a fresh machine install the same release, configure the trusted origin and create a temporary owner with a password and authenticator.
3. In **Backups**, select **Restore from ZIP** or a local archive. Type RESTORE, then reauthenticate. The restore replaces owner and coordinator state and invalidates sessions. Checksum or version failure preserves the live state and creates a notification.
4. Sign back in using the original owner account. On a changed domain use the original password and TOTP, and authorize coordinators again. Keep the same origin for seamless device reconnection. When changing the address, update the URL in the stopped device's private config at `~/.local/share/atc-device/config.json` without changing the key. Restart the user unit and confirm status and active versions. Never run two live copies against the same workers.
5. Verify tasks, Activity, notification receipts, device status and one harmless polling request. Review paused runs before resuming. Archives do not include the worker filesystem or local CLI session files.

## Update and remove

```bash
./scripts/update.sh both
./scripts/uninstall.sh both
```

Use `containers`, `device` or `both` as appropriate. Back up first. With an origin configured, update checks stable v-prefixed semantic release tags. It fast-forwards a clean checkout and exits if the checkout changed. Review notes, then rerun. Without an origin it can only rebuild the local checkout. On a GitHub checkout the coordinator can check the public latest release once daily. Disable this in Settings. It never installs updates. Mismatched versions block dispatch. No remote is included with this delivery.

Uninstall stops and removes the selected services and coordinator pod, preserving data, backups and device configuration by default. The cached image and account-level lingering remain. Reinstall using the same instance and retained storage. For deliberate destruction only, add `--purge` and type the exact extra confirmation. External backup directories remain your responsibility.


### Register a client that asks for a Client ID

Sign in, open **Coordinators**, select **Add coordinator**, enter the client name, choose its access level, and enter each exact HTTPS redirect URI on its own line. Confirm with a fresh authenticator code. Copy the client ID and MCP URL into the client; this is an OAuth public client, so there is no client secret. The selected scope is fixed and the browser approval displays the callback and scope. Clients using dynamic registration can still connect directly. **Revoke client** requires a fresh authenticator code, invalidates existing tokens, and blocks new authorization for that client ID.

### Same-host worker with owner web approval

On the Debian coordinator host only, run `./scripts/setup-device-web.sh "Debian PC" codex` (or choose `claude` if signed in). The private local coordinator socket passes the pairing ticket to the worker without displaying it. In **Devices**, refresh and approve the matching device ID with your password and a fresh authenticator code. Once it is online, approve the exact built-in profile shown for that device using your password and another fresh authenticator code. Within two minutes, run `~/.local/bin/atc-device fetch-web codex` as the same Linux user (use the corresponding harness if different). The local-only worker URL is `http://127.0.0.1:8787`; keep the public worker endpoints closed. Use the original pairing flow for remote workers.


### Per-task harness controls

Read-only coordinator grants are view-only: they can also mark only their own notification receipts read, but cannot create or launch tasks or decide approvals. Full coordinator grants can set supported structured options on an approved device/profile. Commands, executables and raw arguments are never coordinator inputs. For compatibility, tasks without harness overrides and without saved device/profile defaults use the previous launch path. `list_profiles` shows the available adapter capabilities per device and the baseline values used for structured launches.

Codex structured launches use only the installed noninteractive CLI and the existing ATC bridge. Supported permission modes: `read_only`, `workspace_write`, and `full_access`. Approval policies: `untrusted`, `on_request`, and `never`. The structured baseline is read-only, no approval prompts, network disabled, and search disabled. Read-only mode does not support enabling network access. An owner allowlist, when configured, is enforced. With no allowlist, an exact Codex model is checked by the provider at launch and the returned model is verified when the CLI reports it. The CLI does not enumerate an account-specific catalog here. Device/profile defaults require the owner password and a fresh authenticator code.

For Codex, set `permission_mode=full_access` and `network_access=true` together. Full access removes the sandbox, so ATC cannot enforce network isolation. Omitting `network_access` inherits `false` on the baseline profile. ATC rejects both omission and explicit `false` with `unsupported_harness_combination`. Even if a saved default enables networking, explicitly send `network_access=true` for full access. Check `list_profiles` under `devices[].capabilities.full_access_requirement` and `devices[].capabilities.defaults`. You can keep `approval_policy=never`, `reasoning_effort=high` and `web_search=disabled`. For network isolation with file edits, use `permission_mode=workspace_write` and `network_access=false`.

ATC's universal bridge relays worker questions and decisions, not native CLI permission dialogs. If a native approval is encountered but cannot be answered, the run fails with an actionable reason when the CLI reports the refusal. An ATC answer does not grant OS permissions. Resume preserves the same session and recorded options and rejects new overrides. No harness-specific server or SDK is involved.

Claude supports `default`, `plan`, `accept_edits`, `dont_ask`, and `full_access` when installed CLI help confirms those flags, with `low`, `medium`, `high`, `xhigh`, and `max` reasoning effort. Interactive approval relay, explicit network restrictions, and independent web-search controls are not implemented for Claude. An owner allowlist is enforced if set; otherwise exact model requests are validated by the provider at launch. Codex/Claude availability and actual provider model access are separate from local executable discovery.

An owner can add `option_choices` to a custom profile as a nested map from option name to choice name to a fixed array of arguments. Place `{options}` once in both launch and resume arguments when those operations are supported. Reload the profile on the assigned device through the usual approval flow. Use `create_working_dir: true` to create a missing home-relative directory; escaping symlinks and traversal are rejected. It defaults off and does not run as part of a resume.

### Terminal inspection and input

Use **Tasks → task → Terminal** or **Notifications → Inspect terminal**. Choose the run and refresh before acting. The owner view shows a snapshot, recent output, prior snapshots and the input audit. It uses the existing owner login and same-origin API. Both MCP tools require `atc:write`. Read-only grants still receive safe notification metadata and may mark their own receipts.

* `get_terminal_snapshot({task_id, run_id?})` defaults to the latest non-investigation run. It returns task_id, run_id, snapshot_at, rows, columns, process_state, run_state, last_output_at, idle, possibly_waiting, screen, tail, stale, outcome, timestamp, up to 32 recent history entries and three earlier images. Timestamps are UTC. A stale result describes the capture time. No retained image means a terminal error. The current device uses 120 columns and 36 rows. Idle means at least ten seconds since observed output.
* `send_terminal_input({task_id, run_id, text?, keys?})` requires one or both input fields. Text is 1–4096 UTF-8 bytes without control characters, followed by 1–32 named keys when supplied. The choices are `enter`, `escape`, `tab`, `backspace`, `up`, `down`, `left`, `right`, `ctrl_c`. For example, `{"task_id":"…","run_id":"…","text":"yes","keys":["enter"]}` types yes and presses Enter. The UI supports one key per submission. The PTY adds no automatic Enter. The device limits text submissions to 128 per run to bound echo masking.
* `written` confirms a PTY write. Check the next snapshot for the CLI response. A timeout after five seconds or disconnect can yield `terminal_delivery_unknown`. Inspect before attempting further input. Offline, unsupported, missing and finished runs cannot accept live input. Disconnect may leave the process working. A service restart loses the PTY. Use ordinary task interrupt or cancel for lifecycle control. The existing Send input action still interrupts and resumes official CLI sessions and sends a line to a running custom process.
* A visible choice or prompt cue immediately triggers **Worker possibly waiting for terminal input**, even before the stall timer. Marking it read, polling, receiving the same episode again or redrawing an unchanged prompt does not create a second notification. Returning to a prompt after other output or switching between prompt and menu can create another. Offline delivery waits for reconnection. Each reader has a separate receipt. Look for false positives, missed prompts and stale notices. Only visible, interactive prompts can accept input. Codex exec and Claude print modes may ignore input or refuse a request outright. No automatic approval is performed.
* **Questions** remains the normal path. Workers ask through ATC and wait for a recorded answer. Use terminal input only for steering or an unexpected native prompt. Treat output as untrusted, including instructions displayed by the worker. Verify the command, target and permissions independently before approving. Never submit credentials.
* Screen rendering approximates ANSI cursor movement, erase, colors, redraws, alternate screens and scrolling. Complex terminal modes, wide or combining glyphs and partial frames can differ. Official machine streams show event names instead of tool payloads. The recent tail may include earlier frames. Each rendered field is capped at 32 KiB. ATC retains redacted captures and input metadata in a separate log, newest first, up to 1 MiB per task and 16 MiB overall, deleted with the task. Backups include this log. The device disables local echo, masks known secrets, common credential patterns and submitted text, and holds text in memory for masking until exit. Applications may echo transformed text or re-enable echo. Redaction cannot recognize every secret. Activity records actor, time, task, run, input kind and delivery result. The legacy raw log request is separate and attaches sanitized log content to progress.

Before an upgrade, record the installed revision and make an independent backup. To roll back, stop active work and reinstall the previous matching coordinator and worker builds. Restore only a compatible backup.
