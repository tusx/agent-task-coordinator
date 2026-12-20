# Agent Task Coordinator (ATC)

ATC coordinates work between an owner, AI coordinators and Linux worker devices. The dashboard shows who created each task, who coordinates it, what the worker has done and which decisions need attention.

## Install v1.2.0

Use a normal Linux account with a systemd user session. Read the [prerequisites and network setup](docs/OPERATIONS.md) and [security model](SECURITY.md) first. Set up a trusted HTTPS origin before enrollment for remote access. The coordinator publishes HTTP on port 8787 by default. Restrict access before starting it.

```bash
git clone --branch v1.2.0 https://github.com/tusx/agent-task-coordinator.git
cd agent-task-coordinator
```

Choose one command for each host.

| Role | Command | Requirements |
| --- | --- | --- |
| Coordinator, web UI and tool services | `./scripts/setup.sh main` | Rootless Podman, Node 22.23.4 or newer, npm, Xvfb and [browser dependencies](docs/TOOLS.md) |
| Worker for an existing coordinator | `./scripts/setup.sh device` | Go 1.27.5 or newer and a supported harness |
| Both on one host | `./scripts/setup.sh both` | Both sets of prerequisites |

1. Enroll the owner using the local setup code, a password and an authenticator. Run `./scripts/finish-setup.sh` on the coordinator host if setup was interrupted.
2. Open **Devices → Pair device**. Enter the URL and pairing code at the worker prompt. Approve only the matching device.
3. Open **Devices → Worker Agent Profiles**. Confirm the intended profile and check its loaded version. Keep credentials and codes out of tasks, chat and issues.
4. Connect a coordinator through **Coordinators** using the displayed MCP endpoint and OAuth. Choose a default in **Settings** or select it when creating a task.

## Operations

- [Installation, backups and updates](docs/OPERATIONS.md)
- [Worker profiles, tools and permissions](docs/TOOLS.md)
- [MCP reference](docs/MCP-Reference.md)
- [Releases](https://github.com/tusx/agent-task-coordinator/releases) and [change log](CHANGELOG.md)
- [License](LICENSE)

Back up the coordinator before an upgrade. Stop or finish active work and install matching coordinator and device versions. Keep untrusted workers separate from sensitive services.
