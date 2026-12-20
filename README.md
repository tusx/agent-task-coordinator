# Agent Task Coordinator (ATC)

ATC coordinates work between an owner, AI coordinators, and paired worker devices. It tracks task assignments, questions, blockers, and completion evidence. The coordinator manages the workflow; the worker runs the selected harness in its assigned environment. Project files stay on the worker.

## What this repository contains

This public checkout contains the Linux worker source and setup scripts. It does **not** contain the server source, a running instance, or its private data. There is no stable server-and-worker GitHub release yet. To run a worker against an existing ATC server, use a reviewed worker revision from this repository. To self-host the coordinator, obtain a trusted complete coordinator checkout or a release that explicitly includes it.

## Set up a Linux worker

Before starting, use a normal account on the worker device and check that Git, Go and the intended harness are installed. Have the ATC coordinator URL and its owner available to approve pairing. The steps below select only the worker, not a new coordinator.

```sh
git clone https://github.com/tusx/agent-task-coordinator.git
cd agent-task-coordinator
./scripts/setup.sh device
```

On the server dashboard, open **Devices → Pair device**. Follow the terminal prompts and use the coordinator URL and pairing code. Approve the matching device, then activate the intended profile. Check **Devices** for an online worker and the confirmed profile version before assigning work. Never paste pairing codes, authenticator codes or credentials into chat or issues.

## Documentation

- [ATC operator guide](docs/ATC-Guide.md): installation, device and profile activation, updates, role permissions, tasks, blockers and review.
- [ATC MCP reference](docs/MCP-Reference.md): the current ATC tool reference. Tools may differ on older installations; check the connected instance and your grant.
- [GitHub releases](https://github.com/tusx/agent-task-coordinator/releases): check for reviewed releases. Do not mistake a source checkout or documentation update for a stable release.
- [License](LICENSE)
