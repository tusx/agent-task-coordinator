# ATC operator guide

This guide describes the maintained ATC interface. Older worker snapshots can differ. Support for a feature and authorization to use it are separate. Do not include instance credentials or private addresses.

Copy one command block at a time. Run worker commands on the worker host as the account that owns its systemd unit; run coordinator commands on the coordinator host. Commands assume the default `atc` instance unless noted. Dashboard and MCP actions do not have a general-purpose terminal equivalent; use the named interface for those steps.

## Start here: what ATC does

### Before you start

Open the dashboard on the ATC instance you run or are authorized to use. Agents can read this topic through their connected guide tool.

### Steps

1. ATC is the coordination system for assigning work, tracking runs, holding questions and reviewing results. ATC does not replace the worker harness, grant operating-system access, or make owner decisions.
2. Read only the topic you need: owner-and-access, coordinator-workflow, worker-workflow, task-structure, profile-reload, model-settings, blockers, or review. The short connection instructions are a pointer to this guide, not a substitute for the task and its latest checkpoint.
3. Use Tasks for current task records and assignments, Questions for pending decisions, and Blockers for stopped or waiting work. The Wiki does not copy live task titles, credential data, or private question content.
4. Long dashboard lists show twenty items per page. Previous and Next keep the active list filters; changing a filter starts again at the first page.

### Check it worked

Find Tasks, Questions, Blockers, Devices, Profiles and Wiki, and identify your role before using any controls.

### If it does not work

If a tab or tool is absent, check the installed version and your grant rather than guessing or using another account.

## Owner access and approval

### Before you start

Sign in as owner on your ATC dashboard. Know the exact app, device or connection you intend to approve.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. The owner manages devices, profile versions, coordinator grants, approvals and final verification. Pair in Devices, edit and activate in Profiles, answer in Questions or Blockers, and review results in Tasks. A device, profile or coordinator role does not grant unlimited authority.
2. A read-only coordinator grant may inspect permitted records and the guide. A full-access grant permits supported changes within its scope, not automatic approval of new work, secret use, or production changes.
3. Worker access is bound to the assigned run and its allowed bridge tools. Role descriptions in the Wiki do not grant any permissions. Keep credentials out of answers, logs and progress.

### Check it worked

Check the matching connection and granted scope under Coordinators, or the approved device under Devices.

### If it does not work

If the identity, callback or scope differs, decline and look up its correct configuration. Never share authentication codes.

## Coordinator workflow

### Before you start

Connect to the intended ATC server using your own grant. Have the task ID or search by its title.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Start by checking the existing task, owner approval, assignment, active runs, blockers, and overlapping files or services. Reuse the task record and existing session if it is safe.
2. Keep one person or coordinator accountable for the next decision. Separate planning, execution and independent verification. Offer the smallest decision the owner needs to make, once; report outcomes and next steps in ATC.
3. Follow the same task from start to finish: Tasks → find the existing record → confirm its assigned device/profile and last run → use Questions or Blockers if it is waiting. If coordinating via MCP, fetch the current task before each state-changing operation. Another agent’s note is not owner approval.

### Check it worked

The record should show the intended assignment, latest run and the next step. Verify changes with a fresh task read.

### If it does not work

If another worker is active, the owner has not approved the next step, or your grant is insufficient, hold the affected work and report one precise blocker.

## Worker workflow

### Before you start

Use the MCP bridge for your assigned run on the paired device. Check the authorized workspace and exact tests.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Check your assigned task, device, profile, exact scope and tests. Keep changes isolated, do not overwrite other work, and report meaningful progress rather than repeated activity.
2. Use read_atc_guide for a specific topic only when needed. Use the worker bridge to report progress and findings. Before a planned pause, report the last completed step and what stopped you; give concrete options and their impacts when available.
3. Resume only the work covered by the recorded reply and original scope. Submit completion with evidence; do not claim owner verification or broaden permissions.

### Check it worked

Confirm ATC shows the progress report, question or completion evidence attached to that run.

### If it does not work

If the bridge cannot accept a report, do not claim success. Preserve evidence locally within scope and tell the assigned coordinator when available.

## Tasks, subtasks and parallel work

### Before you start

Use the dashboard or an authorized write coordinator on your instance. Check existing tasks and active work first.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Open Tasks → New task for a goal or standalone job. Open its record to add a subtask, with separate scope and acceptance tests. Pick a compatible active profile, keep workspaces separate and check concurrency before starting another run.
2. Do not assume multiple independent worker runs can be attached to the same task record. Use separately assigned subtasks for parallel work when supported. Harness-internal subagents are not independent ATC workers.
3. Shared coordinator assignment and same-task workstreams are being tracked separately. Until the deployed tool list shows those controls, use only the available handoff and communication mechanisms.

### Check it worked

Check that parent and children show separate scopes and compatible assignments and that no other run was started unintentionally.

### If it does not work

If a parent, device or profile is missing or the work overlaps, stop before assigning and resolve the prerequisite.

## Set up ATC or a separate worker

### Before you start

Use a normal user account on your Linux coordinator host or paired worker. Get the authorized repository and compatible reviewed version before cloning.

### Steps

1. Choose the coordinator to host ATC or a worker to connect to an existing coordinator. The public checkout below contains the worker, not the coordinator. Use a trusted complete checkout for the server.
2. Check Git and user services on either Linux host. Check Go and the intended harness on a worker, or rootless Podman on a server. Run only the check for your intended harness.

```sh
command -v git
systemctl --user show-environment >/dev/null
```

```sh
go version
```

For a Codex worker:

```sh
command -v codex
```

For a Claude Code worker:

```sh
command -v claude
```

```sh
podman info --format '{{.Host.Security.Rootless}}'  # coordinator only; expect true
```

3. **Worker only:** clone the public checkout. If you already have a checkout, open a terminal there instead. This is source setup, not a stable binary release. Before building, check out the exact reviewed commit your administrator provides.

```sh
git clone https://github.com/tusx/agent-task-coordinator.git
cd agent-task-coordinator
git log -1 --format='%h %s'
```

```sh
printf 'Reviewed commit or tag: '
IFS= read -r atc_ref
test -n "$atc_ref" && git switch --detach -- "$atc_ref"
```

4. Open **Devices → Pair device** in the owner's dashboard. Copy the coordinator URL and use the one-time pairing code in the installer prompt, not on the command line or in chat. From the reviewed worker checkout run:

```sh
./scripts/setup.sh device
systemctl --user is-active atc-device.service
```

5. **Coordinator only:** clone the complete repository approved by your administrator. Check out the reviewed commit or release as in step 3. Confirm the checkout contains `coordinator/` before installing; choose `both` only if you want a worker installed here too. Configure the intended HTTPS origin before enrolling the owner if other machines will connect.

```sh
printf 'Trusted full ATC repository URL: '
IFS= read -r atc_repo
test -n "$atc_repo" && git clone -- "$atc_repo" atc && cd atc
```

```sh
test -d coordinator && ./scripts/setup.sh containers
systemctl --user is-active atc-coordinator.service
```

If the server is installed but owner setup was deferred, resume from its checkout in a local terminal:

```sh
./scripts/finish-setup.sh
```

6. In **Devices**, confirm the worker is online, then activate only the intended profile. Pairing alone does not start work.

### Check it worked

The coordinator dashboard opens on the intended origin; a worker shows online and compatible, with the selected profile confirmed.

### If it does not work

If no reviewed version is available for your role, or pairing does not match, stop and ask the instance owner. Do not switch origins or reset keys blindly.

## Update ATC software or reload a profile

### Before you start

Use the owner account and the existing checkout on the machine whose software you are updating. Verify the stable release, no conflicting local changes, idle work and a coordinator backup.

### Steps

1. Software updates and profile reloads are separate. A profile reload changes how future work runs on a specific already-paired device. A software update changes the worker binary, the coordinator, or both.
2. If you already have a Git checkout, run git status --short from it. If it reports local changes, preserve them before updating. Compare your checked-out version with the latest trusted stable release for your installation. If none exists, do not guess a tag or install from an unknown branch.
3. For a full checkout that includes the release update scripts, review the release notes and make a verified backup before a coordinator update. Wait for ATC to have no running or queued work before touching the coordinator; before updating a particular worker, make sure that device has no active work. Use ./scripts/update.sh containers for the server or ./scripts/update.sh device for the worker; use both only if both are installed and approved for that downtime.
4. The current checkout updater may first fast-forward the reviewed release and stop. Read the update notes and rerun the same role command to apply only after review. If it reports no stable release, fails, or local history differs, stop and inspect rather than forcing Git or restarting blindly.
5. To reload a profile without a software update, use Devices to see what the device confirmed and which profile is waiting. Use Profiles → Approve idle reload for an eligible version. For Manual activation required, use the Profile activation and reload topic and the confirmed device terminal command.
6. Settings can check for releases when a repository is configured. It is not a combined browser installer. A future updater would show the exact profile or installed component, current and target versions, whether a reload or restart is required, and require approval before applying only that selection. No automatic software upgrade is enabled by the profile reload setting.

**Check the existing checkout first** (read-only; use the directory you originally cloned):

```sh
git status --short
git log -1 --format='%h %s'
cat VERSION
git tag --points-at HEAD
```

**Worker software only** (idle worker, reviewed release, and clean checkout):

```sh
./scripts/update.sh device
```

**Coordinator software only** (complete checkout, verified backup and no active or queued work):

```sh
./scripts/update.sh containers
```

If the updater says it changed the checkout and asks you to rerun, read the notes before repeating the same command. If no stable compatible release is available, stop. Status checks, run on the matching machine:

```sh
systemctl --user is-active atc-device.service
"$HOME/.local/bin/atc-device" version
```
```sh
systemctl --user is-active atc-coordinator.service
curl -fsS "http://127.0.0.1:$(cat "$HOME/.config/atc/port")/health"
```

### Check it worked

Check the reported installed version, coordinator health and worker reconnect. A profile-only change instead must match the device’s confirmed profile version.

### If it does not work

If validation fails, keep or restore the last verified release and its backup. Do not force Git or retry an unknown upgrade blindly.

## Profile activation and reload

### Before you start

On your ATC dashboard identify the exact device and profile. For manual activation, open a terminal on that device as the worker’s normal user and wait until the device is idle.

### Steps

1. Open Devices and use How to apply this profile to jump straight to this article. The latest version is applied only when the device confirms it.
2. Profile approval required: sign in to the paired machine as the worker user and run the command below. Check the profile name and version, type y only for the one you intend, and enter the owner’s fresh authenticator code at the terminal prompt if requested. Answer n for other profiles.
3. Assisted first installation only: open Devices and select Approve Codex profile or Approve Claude profile if the online device offers that button. Complete the owner confirmation, then follow the device’s activation prompt. Existing profile reloads do not use this button.
4. Waiting for profile approval: open Profiles, choose Approve idle reload on that pending version if shown, and complete the confirmation. For future model-only edits you can check Reload these model settings once this device is idle while saving.
5. Pending profile reload: wait for the device to be connected and idle. Refresh Devices to check progress. Do not restart a running worker just to clear that label.
6. Manual activation required: wait for active work to stop. On the paired device as the worker user, run the worker command below. Check the name and version, choose y for that profile and n for any other. An already activated profile normally needs no new code. Return to Devices and wait for Latest profile applied.
7. Waiting for device confirmation: keep the worker online. If the versions still differ, check that the activation was performed under the worker’s account on the right device. Do not re-pair or reset credentials to work around a pending profile.
8. If the dashboard returns to sign-in, use a fresh code there. Reading the Wiki never needs an extra code, and codes should never go into chat or task notes.
9. A loaded profile shows what the worker is configured to request, not proof that the provider used a particular model or tier.

**On the paired worker, as its normal service user**, paste this to fetch or apply the approved profile. It works even if the binary is not on your PATH:

```sh
"$HOME/.local/bin/atc-device" fetch
```

If the installation uses a custom instance name, check the existing service first; use the executable and instance from that installation rather than the default above.

```sh
systemctl --user list-unit-files 'atc*-device.service' --no-legend
```

A profile fetch normally does **not** require restarting the worker. Only if the procedure for your installation explicitly calls for a worker restart, confirm that the worker is idle and restart only its user unit, not the computer:
```sh
systemctl --user restart atc-device.service
systemctl --user is-active atc-device.service
```

### Check it worked

Devices shows Latest profile applied for the exact version. A profile reload does not certify which model or tier a later run actually used.

### If it does not work

If still pending, check the terminal account, profile version and online device state. Reauthenticate only if ATC actually prompts; never paste codes into tasks.

## Blockers and Work Questions

### Before you start

Open Blockers or Questions on your instance, or use the authorized coordinator read tools. Identify the exact task and pending decision.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Before a deliberate pause, the worker reports the last completed step, the reason it cannot proceed, and any real options. Include project and maintenance impacts when known; never invent them or include credentials or raw logs.
2. Open Blockers, read the last step and reported cause, then choose one offered remedy or enter your own reply. Submit once; ATC checks the exact original session. If no question was filed, check the device, profile or last run instead. Use Questions for separate plan approvals and nonordinary decisions.
3. A lost connection or crash can prevent a worker from filing a report. A stopped or disconnected worker is not proof that the work finished.

### Check it worked

The answered card leaves the owner action list or records the reply; confirm the original run queues as intended. A new genuine stop can return.

### If it does not work

If the question changed or the run is no longer compatible, re-read the record. Do not submit twice or bypass the approval flow.

## Models, task mode, and approvals

### Before you start

Open the applicable device and profile in ATC. Check supported options and your edit grant before making changes.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Open Profiles → edit the harness profile. Set the model, tier and effort, check the device supports them, then save and activate the new version. An explicit task override wins unless a rule locks the setting. Running jobs retain their settings.
2. Harness default uses the normal workflow. Plan first asks for a plan before implementation. Approval policy controls permission prompts, not what permissions the worker has.
3. Use Profiles or the coordinator’s list_profiles tool for the live device’s available models. Entries depend on the profile and harness; this guide is not a current model catalogue.
4. ATC records requested and reported model settings separately. Missing evidence should be identified as missing, not represented as verification.

### Check it worked

The target device confirms the new profile. For a test run, compare requested and reported settings; unknown evidence remains unknown.

### If it does not work

If mismatched or unreported where strict verification is required, hold the task and decide on an approved model or supported tier before proceeding.

## Devices, harnesses, profiles and their limits

### Before you start

Locate the paired worker host and the owner’s Devices view. Have the intended approved profile and harness installed on that device.

### Steps

1. The device is the paired machine. The harness is the worker program, such as Codex or Claude Code. A profile is the versioned execution configuration allowed on that device; it is separate from a coordinator’s access to ATC.
2. In Devices, check online status and the confirmed profile version; in Profiles, check available model IDs and speeds. If a profile is not loaded, resolve activation first. If model or tier evidence is missing, do not assume it was applied.
3. A run is bounded by device capacity, profile and task options, sandbox and network access, and approvals. A request does not grant secrets, wider files, a different model or another device. If an option is unsupported in the harness, stop or obtain an approved alternative.

**Worker-side checks** (read-only; use the account that owns the default worker service):

```sh
systemctl --user show atc-device.service -p LoadState -p ActiveState -p Result -p FragmentPath
"$HOME/.local/bin/atc-device" version
journalctl --user -u atc-device.service -n 30 --no-pager
```

Read the logs locally. Never share credentials, pairing codes, or private task data from logs.

### Check it worked

The device is online, compatible and confirms the expected profile; current run counts remain within assigned limits.

### If it does not work

Resolve offline connectivity, pending activation or a missing harness before retrying. Do not change permissions or turn off safeguards to get a run started.

## Coordinator MCP reference

### Before you start

Use your own authorized coordinator grant and inspect its live tools list before applying reference instructions.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Use the tool catalogue for your grant, not this guide as authorization. To read one workflow and its limits, ask read_atc_guide for tool- plus the dashed tool name, such as tool-list-blockers.
2. A write grant authorizes only actions and tasks within scope. Owner-only actions, approval decisions, and task/session identity still apply.

### Check it worked

The cited tool is present for your grant and returns the expected result on the exact task.

### If it does not work

If a tool is unavailable or authorization is refused, check role and scope; do not substitute a broader action.

## Worker bridge reference

### Before you start

Use the worker bridge attached to your assigned run, not a coordinator account or unrelated terminal.

**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Workers use a run-scoped bridge to report, ask, and hand back results. It cannot change owner settings, approve work, assign other workers, or view unrelated private tasks.
2. Read one tool guide using worker-tool- and the dashed name, such as worker-tool-ask-questions.

### Check it worked

ATC acknowledges the report or shows the resulting question on the same run.

### If it does not work

If the bridge is unavailable, preserve scope and notify the coordinator. Do not open an unrelated run to work around it.

## Completion and review

### Before you start

Open the completed task on the intended ATC instance and collect the worker’s result and agreed acceptance tests.
**Where to do this:** use the dashboard or an authorized MCP client as described below. Do not try to replace role checks or approvals with terminal commands.

### Steps

1. Open the task after the worker reports complete. Check the artifacts and run the promised tests independently. Report exactly what passed and what remains uncertain. Record Complete unverified if final verification is still pending; use Verified complete only with explicit owner confirmation.
2. Do not mark interrupted, parked or untested work verified. Follow the task approval, device and profile boundaries.

### Check it worked

Record what you independently checked and confirm the resulting status matches what the owner approved.

### If it does not work

If evidence is incomplete or results differ, leave the task unverified and state exactly what remains, without declaring completion.
