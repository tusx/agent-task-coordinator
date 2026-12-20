# Releases

## 1.2.0

ATC v1.2.0 is the first public release with both the coordinator and Linux worker source.

- Task cards show the original creator and current coordinator separately. New owner tasks select an eligible coordinator. Subtasks inherit the parent lead by default.
- The responsive dashboard includes live task ordering, worker timers, task goals, compact subtasks and activity details.
- Worker Agent Profiles show device activation, loaded versions and reload status. Owners can delegate edits to selected default instructions.
- Authenticated MCP clients can discover permitted tools and request approvals. The optional integrations include a KeePass-compatible vault, a public-page browser and Telegram alerts.

## Installation and upgrades

Use matching v1.2.0 coordinator and worker builds. Back up before upgrading and wait for running work to finish. The stored state and backup format remain at 1.0.0. The scripts build locally from source. The attached Linux amd64 worker is an alternative for manual installs. Verify it with `sha256sum -c SHA256SUMS` in the download directory.

See the [setup instructions](https://github.com/tusx/agent-task-coordinator/blob/v1.2.0/README.md), [operations guide](https://github.com/tusx/agent-task-coordinator/blob/v1.2.0/docs/OPERATIONS.md) and [tool permissions](https://github.com/tusx/agent-task-coordinator/blob/v1.2.0/docs/TOOLS.md).

Codex and Claude Code support the ATC bridge. Other bundled presets support text output. Agent sign-in with vault credentials remains disabled.

ATC-Components: both
