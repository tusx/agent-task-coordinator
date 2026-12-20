import { S, iso } from './core.ts'
import { approval, status } from './handoff.ts'
import { blocked, checkpointQuestions } from './discussion.ts'

// Only server-generated references and fixed vocabulary leave this projection.
// Never parse report text, reasons, discussion messages, answers or terminal output.
const closed = (t: any) => ['verified_complete', 'cancelled'].includes(t.status)
const current = (t: any) => t.runs?.findLast((r) => !r.investigation)
function batch(t: any) {
  const b = t.batches?.at(-1)
  return t.status === 'waiting_for_answers' &&
    ['open', 'partially_answered'].includes(b?.state) &&
    b.run_id === current(t)?.id
    ? b
    : undefined
}
function responsible(t: any) {
  const root = t.parent_task_id ? S.tasks.find((x) => x.id === t.parent_task_id) : t
  const lead = root?.lead_id ?? root?.created_by
  return (t.delegate_id && !t.escalation ? t.delegate_id : lead) === 'owner' ? 'owner' : 'coordinator'
}
export function waitingSummary(t: any, actor: string) {
  const summary = (blocker: string, who: string, next_step: string, source = 'task.status') => ({
    blocker,
    actor: who,
    next_step,
    source,
    last_progress_at: Number.isFinite(t.last_progress) ? t.last_progress : null,
  })
  const unknown = () => summary('Unknown', 'Unknown', 'Unknown', 'Unknown')
  if (closed(t)) return summary('None', 'None', 'None')
  if (blocked(t.id))
    return checkpointQuestions(t, actor)
      ? summary('Conflicting decisions', 'owner', 'Clarify the conflicting private decision', 'discussion')
      : unknown()
  const h = t.handoff
  if (h) {
    const state = status(t)
    if (state === 'offered')
      return summary('Handoff offered', 'coordinator', 'Accept or decline the handoff', 'handoff')
    if (state !== 'accepted')
      return summary(
        'Inactive handoff',
        'owner',
        'Review the handoff and select a valid coordinator',
        'handoff',
      )
    if (h.worker) {
      const a = approval(t).status
      if (a === 'Declined')
        return summary(
          'Scope declined',
          'coordinator',
          'Stop and revise the declined scope',
          'owner decision',
        )
      if (a !== 'Approved')
        return summary('Scope awaiting approval', 'owner', 'Review the current handoff scope', 'handoff')
    }
  }
  switch (t.status) {
    case 'waiting_for_answers': {
      const b = batch(t)
      if (!b) return unknown()
      const stage = t.escalation?.stage
      if (stage === 'owner') return summary('Owner input', 'owner', 'Reply to the lead', 'team escalation')
      if (stage === 'lead')
        return summary(
          'Lead review',
          responsible(t),
          'Review the escalation and request owner input',
          'team escalation',
        )
      if (stage === 'relay')
        return summary(
          'Reply ready',
          responsible(t),
          'Relay the owner reply to the worker',
          'team escalation',
        )
      return summary(
        b.kind === 'plan_approval' ? 'Plan review' : 'Open questions',
        h ? 'owner' : responsible(t),
        b.kind === 'plan_approval'
          ? 'Approve or revise the pending plan'
          : 'Answer the remaining questions in round ' + b.round,
        'question batch',
      )
    }
    case 'unassigned':
      return h && !h.worker
        ? summary('None', 'coordinator', 'Review the accepted handoff scope', 'handoff')
        : summary(
            'No worker assigned',
            h ? 'coordinator' : responsible(t),
            'Select an authorized device and profile',
          )
    case 'running':
      return t.possibly_stalled
        ? summary('Progress overdue', 'coordinator', 'Check the active run before intervening', 'stall timer')
        : summary('None', 'worker', 'Continue the active run')
    case 'queued':
      return summary('Queued', 'coordinator', 'Check device availability and queue position')
    case 'paused':
      if (t.staged) return summary('Paused', h ? 'coordinator' : responsible(t),
        h && !h.worker ? 'Review the accepted handoff scope' : 'Confirm execution approval before assigning to the queue')
      return summary('Paused', h ? 'coordinator' : responsible(t), 'Review the paused run before resuming')
    case 'failed':
      return summary(
        'Run failed',
        h ? 'coordinator' : responsible(t),
        'Review the failed run before any retry',
      )
    case 'worker_reported_complete':
      return summary(
        'Worker result unverified',
        h ? 'owner' : responsible(t),
        'Review the worker report and record the unverified result',
      )
    case 'complete_unverified':
      return summary('Verification pending', 'owner', 'Verify the result and confirm completion')
    default:
      return unknown()
  }
}

function evidence(t: any) {
  const completed = t.runs?.findLast((r) => !r.investigation && r.state === 'complete')
  const report = completed && t.progress?.findLast((p) => p.kind === 'progress' && p.run_id === completed.id)
  const verified =
    t.status === 'verified_complete' &&
    S.activity.find((e) => e.target === t.id && e.action === 'mark_verified_complete' && e.actor === 'owner')
  const history = t.handoff?.history || []
  const index = history.findLastIndex((e) => e.event === 'decision' && e.actor === 'owner' && e.scope)
  const decision = history[index]
  return {
    worker_reported: report ? { progress_id: report.id, run_id: report.run_id, at: report.created_at } : null,
    verified:
      t.status === 'verified_complete' && verified
        ? { activity_id: verified.id, by: 'owner', at: verified.created_at }
        : null,
    owner_decision: decision
      ? {
          by: 'owner',
          at: decision.at,
          decision: decision.status,
          scope_ref: 'handoff.history[' + index + '].scope',
          revision: decision.revision,
          current: approval(t).status === decision.status && t.handoff.decision?.at === decision.at,
        }
      : null,
  }
}

// Stored separately so task spreads, search and dispatch never serialize history.
// Called only at mutation boundaries, in the same SQLite snapshot as the task.
export function checkpoint(t: any, event: string, by: string) {
  if (!t) return
  const rows = ((S.checkpoints ??= {})[t.id] ??= [])
  const b = batch(t)
  const questions = closed(t) ? [] : checkpointQuestions(t, 'owner') || []
  const run = current(t)
  const p = run && t.progress?.findLast((p) => p.kind !== 'log' && p.run_id === run.id)
  const { owner_decision, ...proof } = evidence(t)
  // Historical scope validity must never be read as present authorization.
  const data = {
    status: t.status,
    run_id: run?.id,
    progress_id: p?.id,
    handoff_revision: t.handoff?.revision,
    handoff_event_count: t.handoff?.history.length,
    batch_id: b?.id,
    pending: b?.questions.filter((q) => !q.answer).map((q) => q.id),
    stage: t.escalation?.stage,
    questions,
    waiting: waitingSummary(t, 'owner'),
    ...proof,
    owner_decision: owner_decision && {
      by: owner_decision.by,
      at: owner_decision.at,
      decision: owner_decision.decision,
      revision: owner_decision.revision,
      scope_ref: owner_decision.scope_ref,
      valid_at_capture: owner_decision.current,
    },
  }
  if (JSON.stringify(rows.at(-1)?.data) === JSON.stringify(data)) return
  rows.push({ revision: rows.length + 1, at: iso(), event, by, data })
}

export function resumeCheckpoint(t: any, actor: string) {
  const rows = S.checkpoints?.[t.id] || []
  const questions = checkpointQuestions(t, actor)
  const allowed = new Set((t.batches || []).map((b) => b.id))
  const history = rows
    .filter(
      ({ data, event }) =>
        (!data.batch_id || allowed.has(data.batch_id)) &&
        (questions ||
          (!data.questions.length && !event.endsWith('_question') && event !== 'record_private_decision')),
    )
    .map(({ revision, at, event, by, data }) => ({
      revision,
      at,
      event,
      by,
      ...data,
    }))
  const b = batch(t)
  const waiting = waitingSummary(t, actor)
  const proof = evidence(t)
  // Only an owner-authored plan answer refers to owner approval of that exact plan.
  // This historical reference cannot grant worker or handoff permission.
  const plan = t.batches?.findLast(
    (b) =>
      b.kind === 'plan_approval' &&
      b.state === 'answered' &&
      b.questions[0]?.answered_by === 'owner' &&
      b.questions[0].answer?.toLowerCase() === 'approve',
  )

  return {
    task_id: t.id,
    run_id: current(t)?.id,
    captured_at: history.at(-1)?.at || null,
    revision: history.at(-1)?.revision || 0,
    history,
    owner_plan: plan
      ? {
          batch_id: plan.id,
          question_id: plan.questions[0].id,
          run_id: plan.run_id,
          by: 'owner',
          at: plan.questions[0].answered_at,
        }
      : null,
    ...proof,
    verified: proof.verified || (t.status === 'verified_complete' ? history.at(-1)?.verified : null) || null,
    pending_questions: [
      ...(b?.questions.filter((q) => !q.answer).map((q) => ({ id: q.id, batch_id: b.id })) || []),
      ...(!closed(t) ? questions || [] : []),
    ],
    blocker: waiting.blocker,
    actor: waiting.actor,
    source: waiting.source,
    next_step: waiting.next_step,
  }
}
