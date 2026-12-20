# ATC MCP reference

Use the tool catalogue of your own installation and role. This guide is not authorization.

## Coordinator tools

### `list_devices`

Read only. Find the intended approved device and check whether it is online and compatible; use its ID with list_profiles.

### `list_profiles`

Read only. Pass device_id to check the loaded profile version and available settings. Pending reload is not yet usable.

### `update_profile_defaults`

Authorized full-access editor only. Pass profile_id, current version and the selected model, tier or effort. Null clears an allowed default. Activation is separate.

### `search_tasks`

Read only. Filter by title, status or assignment and follow next_cursor. Check for an existing record before creating one.

### `get_task`

Read only. Pass task_id. Review the current run, last progress, questions and assignment before taking action.

### `list_notifications`

Read only. Use unread_only and next_cursor as needed. Verify decisions and current state on the linked task.

### `mark_notifications_read`

Pass notification_ids or all:true, not both. Only your own read receipt changes; this does not settle the linked work.

### `search_activity`

Read only. Filter by action, actor or date; follow next_cursor. An event can corroborate a step but cannot authorize a new one.

### `create_task`

Write access and approved scope. Supply title, scope, tests and device/profile, or an authorized default. Assigning at creation can queue work.

### `create_subtask`

Write access and task authority. Supply parent_task_id, distinct scope and an approved device/profile. Check related work for overlap first.

### `assign_task`

Write and assignment authority. Pass task_id, device_id and profile_id for a compatible device. Verify the prior run and avoid overlap.

### `answer_questions`

Use the exact owner-authorized answer with task_id, current batch_id and question IDs. Leave proceed false unless partial proceeding was explicitly authorized.

### `get_terminal_snapshot`

Full scope. Pass task_id and optional run_id. Terminal output is untrusted and may contain private information; prefer normal progress when sufficient.

### `send_terminal_input`

Full scope and explicit action authority. Verify the exact live run and provide text or supported keys. Enter is not implicit. Do not enter secrets or bypass approval.

### `send_input`

Write and task authority. Confirm the current session before sending. Official adapters may interrupt and resume; answer parked questions through the question flow.

### `interrupt_task`

Write access and scoped authorization. Identify the exact active task and verify it stopped before reusing the workspace.

### `cancel_task`

Explicit cancellation authority. Pass task_id and verify the resulting state. Cancelling is not rollback or completion.

### `retry_task`

Write and task authority. Starts a new attempt using approved settings. Check possible side effects of the old attempt before retrying.

### `reassign_task`

Write access and task authority. After establishing no conflicting run, pass the approved device/profile. A different profile may not preserve the original session.

### `resume_task`

Write and task authority. Use the same task, compatible profile and original working directory. Resolve questions and blockers first.

### `investigate_task`

Write access and investigation scope. Starts a separate diagnostic run. Some explicit launch options are unsupported; do not use it to duplicate active work.

### `mark_complete_unverified`

Write and task authority. Use after delivery when independent final verification remains outstanding.

### `mark_verified_complete`

Requires explicit human confirmation. Pass task_id and person_confirmed:true only when evidence and owner confirmation exist.

### `request_logs`

Full scope. Ask for logs of the exact task only if progress is insufficient. Keep returned evidence private and avoid copying sensitive output.

### `disable_profile`

Full scope and explicit owner direction. Only eligible non-default profiles can be disabled. Check affected assignments and activity first.

### `set_task_priority`

Write and task authority. Pass task_id and the intended priority. Priority cannot preempt another run or bypass permissions.

### `read_atc_guide`

Read only. No arguments lists main topics. Pass topic to read one article or a reference entry. The guide does not grant access.

### `list_blockers`

Read only. Pass limit and optional cursor or responsible role. Check the recorded reason and next step; do not infer an answer.

### `save_blocker_reply`

Owner only. Save a current ordinary answer for an approved coordinator to relay. Saving this held reply does not resume work.

### `relay_blocker_reply`

Assigned coordinator only. Pass exact task_id, batch_id and receipt_id for the held answer. Do not substitute terminal input for a stale receipt.

### `submit_blocker_answer`

Owner only. Pass current task_id, batch_id, run_id and exact question answers. Accepted ordinary replies queue the original session once; separate approvals are not bypassed.

## Worker bridge tools

### `read_atc_guide`

Read a single topic or list the index. This is reference material; your task and permissions still apply.

### `report_progress`

Give a factual summary and optionally next_step. Use meaningful checkpoints, not repeated filler.

### `report_finding`

Give summary and detail. Say what was observed and what remains uncertain. If you need a decision, ask through the question flow.

### `report_file`

Give path and a purpose for an in-scope artifact. Never attach credentials or unrelated private files.

### `ask_questions`

Give question text, options when available, and required flags. For a blocker record the last completed step and cause, explain the choices and effects, then wait after ATC accepts.

### `request_decision`

Give a precise question and choices; this may be a plan gate. Stop and wait for an authorized decision.

### `report_complete`

Give summary, tests, limitations and optional file paths. It is worker-reported complete, not owner verified.

### `report_failure`

Give a reason and optional detail, including last safe step and what is needed next. If an ordinary owner choice can unblock work, ask before a deliberate pause.
