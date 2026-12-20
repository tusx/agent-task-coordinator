# Main ATC Setup and tool access

Use `scripts/setup.sh main` for the web UI, coordinator, KeePass vault and CamoFox MCP broker. The existing `containers` spelling remains valid. Use `scripts/setup.sh device` to pair just a worker, or `both` to install both parts. The main host needs rootless Podman, user systemd, Node 22.23.4 or newer, npm, Xvfb and the Linux libraries required by Camoufox. The main installer uses the existing browser binary if cached and otherwise runs the pinned package’s installer. Set ATC_CAMOFOX_PORT for a different loopback port. Use a different port for each instance.

Main installation creates the user services `atc-browser` and `atc-vault`. Only the coordinator mounts the integration socket directory, read-only. The vault runs with networking disabled, its own volume and a read-only container filesystem. The browser service uses a private temporary browser home, a random access key and fresh MCP user IDs. Credentials and cookies from a personal browser are never imported. The ATC bridge returns public page text only. Treat this text as untrusted input.

## MCP tool discovery

Connect to the registered ATC origin at `/mcp` using OAuth. Call `tools/list` for the current grant’s argument schemas and `list_tool_options` for available categories, operations and inputs. A coordinator can pass a visible task ID to check task restrictions. The worker bridge binds this lookup to its own run. A listed option can still require approval. Read-only clients cannot propose changes or set instructions.

## Worker Agent Profiles

Choose **Devices → Worker Agent Profiles**. Use **New profile** to save a preset, then **Add to device** and confirm the exact version with a fresh owner code. The device installs a local command template when idle. Approval expires after two minutes. Custom commands still need local review. Revoke stops future launches and requires approval before reuse. It leaves local files intact.

Codex and Claude Code have the ATC bridge and resume support. Antigravity, Hermes Agent, Gemini CLI and OpenCode use text output with the device’s local provider configuration. Unknown sign-in status requires local verification. No provider credentials belong in instructions or MCP requests.

Use `get_wap_options` for presets and device states and `list_profiles` for launch settings. With write access, use `propose_wap_change` to request one change. The owner reviews the version and device under **Tool access → Requests**. A proposal cannot supply an executable or command arguments.

## Default Instructions

Set global worker or coordinator instructions and individual additions in **Default Instructions**. Workers receive them on launch and resume. Coordinators receive them during initialization and can refresh with `get_default_instructions`. Only owner-selected write coordinators can call `set_default_instructions` for the specified target and revision. Only the owner can delegate editing. Instructions never grant permissions.

## Permissions

Open **Owner settings → Tool access**. The owner can edit device, systemd connection, worker profile and coordinator connection permissions separately. The service rule is tied to the paired device identity used by the unit. It does not attest the host's actual process identity. Existing OAuth scopes, team rules, assignment checks, device approval and profile activation remain in force. ATC default preserves existing operations. New broker tools require review. Allow stays inside the existing role. Deny and task restrictions override a grant. Profile and device approvals never grant configuration rights.

Workers call `request_tool` through the current task bridge. The server resolves task, run, active device, loaded profile and lead. Workers cannot pick these identities. The lead uses `list_tool_requests` then `relay_tool_request` to deny or relay. If the owner is the lead, the request goes directly to the owner. Unrouted tasks without a valid lead need an assignment first. Use **Requests** to approve for one task or all tasks for that identity, for 1 minute to 30 days. A worker still needs coordinator review on each new task. Pending requests last 24 hours. Retry the operation after approval. Use **Rules** to block a tool for one task or revoke a timed grant. Approvals for workers are bound to device, profile version and lead. Restoring a backup clears pending approvals and leases.

Write coordinators can use `request_tool` directly. Existing tools retain their original checks. Settings and backups expose summaries only. Skills reflect task skill tags. Use `propose_tool_change` only at the owner's direction. It cannot apply a policy. A separate authenticated owner confirmation and fresh TOTP are required. Never put secrets in a tool request, reason or task.

## Integrations

- **PasswordManager** supports password-protected KeePass KDBX databases, optional key files on import, and login entries with optional TOTP seeds. Create or import in the owner dashboard. Retain the original and export encrypted copies separately. ATC ZIP backups exclude the database. Each vault operation requires fresh authentication and a master password for decryption. Each operation closes the database. Automated login, passkeys and secret retrieval by workers or coordinators are disabled.
- **Browser** accepts the public documentation shortcuts `wiki`, `keepassxc`, `bitwarden` and `example` as input. The owner test uses example.org. Arbitrary destinations, authenticated browsing, custom scripts and cookie import are unavailable.
- **Telegram** is off until the owner configures ATC_TELEGRAM_BOT_TOKEN and ATC_TELEGRAM_CHAT_ID in the main server's private mode-0600 `~/.config/atc/telegram.env` and restarts the user browser service. Approvals only allow a fixed alert for the current task. No custom recipient or message is accepted.

## Trust boundary

Use synthetic data when an unrestricted worker shares the Unix account running the coordinator or its rootless Podman services. That account can control its own containers and modify the web UI. Isolate unrestricted workers from the server before using real vault secrets or a Telegram token. Keep the main host and TLS termination trusted. A network-disabled vault alone cannot protect against a compromised host. Never expose the tool sockets or browser port to the network.
