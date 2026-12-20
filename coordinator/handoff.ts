import { S, clock, iso, deny, ok, hash, notice, find } from './core.ts'
import { coordinatorName } from './oauth.ts'

// A grant is the receipt boundary. Several grants for one client are still
// the same coordinator for self-assignment and cycle checks.
function identity(actor: string) {
  const origin = S.owner?.origin
  const g = S.grants.find(
    (g) =>
      g.id === actor &&
      !g.revoked &&
      g.expires > clock() &&
      g.scope === 'atc:write' &&
      g.resource === origin + '/mcp',
  )
  const c = g && S.clients.find((c) => c.client_id === g.client_id && c.origin === origin && !c.revoked_at)
  const name = c && (!c.scope || c.scope.split(' ').includes('atc:write')) && coordinatorName(c)
  if (origin && name && !/client_[a-f0-9]{32}/i.test(name)) return { id: actor, name }
}
function same(a: string, b: string) {
  const client = S.grants.find((g) => g.id === a)?.client_id
  return a === b || (!!client && S.grants.some((g) => g.id === b && g.client_id === client))
}
export function directory(actor: string) {
  deny(actor === 'owner' || identity(actor))
  return S.grants
    .map((g) => identity(g.id))
    .filter((x) => x && !same(actor, x.id))
    .map(({ id, name }) => ({ id, name }))
}
const conflict = (v: any) => ok(v, 'conflict', 409)
export function status(t: any) {
  const h = t.handoff
  if (h.version !== 1 || h.origin !== S.owner?.origin) return 'revoked'
  if (
    ['offered', 'accepted'].includes(h.status) &&
    (!identity(h.to) || (h.from !== 'owner' && !identity(h.from)))
  )
    return 'revoked'
  return h.status
}
export function visible(t: any, actor: string) {
  const h = t.handoff
  return (
    !h ||
    actor === 'owner' ||
    (h.origin === S.owner?.origin &&
      !!identity(actor) &&
      (actor === t.created_by ||
        actor === h.from ||
        (actor === h.to && ['offered', 'accepted'].includes(status(t)))))
  )
}
export function receipt(n: any, actor: string) {
  if (n.recipient === 'owner') return actor === 'owner' && n.category === 'approval_required'
  if (!n.link) return !n.recipient
  const t = S.tasks.find((t) => t.id === n.link)
  if (n.recipient)
    return (
      n.recipient === actor &&
      t?.handoff?.revision === n.revision &&
      status(t) === 'offered' &&
      visible(t, actor)
    )
  return !t || visible(t, actor)
}
function scope(t: any) {
  const h = t.handoff
  return {
    task_id: t.id,
    parent: t.parent_task_id,
    title: t.launch_title ?? t.title,
    instructions: t.instructions,
    role: h.role,
    scope: h.scope,
    from: h.from,
    to: h.to,
    revision: h.revision,
    mode: t.mode,
    working_dir: t.working_dir,
    create_working_dir: t.create_working_dir,
    worker: h.worker || null,
  }
}
export function approval(t: any) {
  const h = t.handoff,
    current = scope(t),
    token = hash(JSON.stringify([current, h.history.length]))
  const decision = h.decision
  return {
    token,
    scope: current,
    ...(decision && JSON.stringify(decision.scope) === JSON.stringify(current) && status(t) === 'accepted'
      ? decision
      : { status: 'Pending' }),
  }
}
function record(t: any, actor: string, event: string, details: any = {}) {
  const h = t.handoff
  t.updated_at = iso()
  h.history.push({ actor, event, at: t.updated_at, revision: h.revision, ...details })
}
export function decide(t: any, actor: string, q: any) {
  deny(actor === 'owner')
  conflict(
    t.handoff &&
      status(t) === 'accepted' &&
      approval(t).token === q.token &&
      !['queued', 'running', 'cancelled', 'verified_complete'].includes(t.status),
  )
  const decision = { status: q.decision, at: iso(), by: actor, scope: scope(t) }
  t.handoff.decision = decision
  record(t, actor, 'decision', decision)
  return { approval: approval(t) }
}
export function executable(t: any, actor: string) {
  deny(
    (actor === 'owner' || actor === t.handoff.to) &&
      status(t) === 'accepted' &&
      approval(t).status === 'Approved' &&
      t.handoff.worker,
  )
}
export function handoff(actor: string, name: string, q: any, create: Function, worker: Function) {
  deny(actor === 'owner' || identity(actor))
  const parent = find(S.tasks, q.task_id)
  const signature = hash(JSON.stringify([name, q]))
  // The event itself is the durable retry index, including child creation.
  for (const t of S.tasks) {
    const prior = t.handoff?.history.find((e) => e.actor === actor && e.request_id === q.request_id)
    if (prior) {
      conflict(prior.signature === signature)
      return { task_id: t.id, revision: prior.revision, status: prior.event }
    }
  }
  ok(visible(parent, actor), 'not_found', 404)
  const h = parent.handoff
  deny(!h || h.origin === S.owner?.origin || actor === 'owner')
  conflict(
    (h?.revision || 0) === q.revision &&
      !['verified_complete', 'cancelled', 'running', 'queued', 'waiting_for_answers'].includes(
        parent.status,
      ) &&
      !parent.runs.some((r) => ['sent', 'running', 'interrupting'].includes(r.state)),
  )
  conflict(
    !S.devices.some((d) =>
      d.outbox?.some(
        (m) => m.task_id === parent.id && ['launch_run', 'resume_run', 'send_input'].includes(m.type),
      ),
    ),
  )
  const event = { request_id: q.request_id, signature }
  if (name === 'respond_handoff') {
    deny(h && actor === h.to && status(parent) === 'offered')
    h.revision++
    h.status = q.accept ? 'accepted' : 'declined'
    record(parent, actor, h.status, event)
    if (q.accept && h.worker) {
      notice('approval_required', 'Worker scope awaiting owner approval', parent.id)
      Object.assign(S.notifications[0], { recipient: 'owner', revision: h.revision })
    }
    return { task_id: parent.id, revision: h.revision, status: h.status }
  }
  const state = h && status(parent)
  const manager =
    actor === 'owner' ||
    actor === (h?.from || parent.created_by) ||
    (state === 'revoked' && actor === parent.created_by)
  if (name === 'withdraw_handoff') {
    deny(manager && ['offered', 'accepted', 'revoked'].includes(state))
    h.revision++
    h.status = 'withdrawn'
    record(parent, actor, h.status, event)
    return { task_id: parent.id, revision: h.revision, status: h.status }
  }
  deny(manager || (state === 'accepted' && actor === h.to))
  if (h && state === 'accepted' && actor === h.to)
    deny(approval(parent).status === 'Approved' || q.kind === 'move')
  const recipient = identity(q.recipient)
  deny(recipient && !same(actor, q.recipient))
  const child = q.kind === 'research'
  // A handoff must not silently supersede a live team assignment.
  conflict(parent.status !== 'complete_unverified')
  if (!h) {
    const root = parent.parent_task_id ? find(S.tasks, parent.parent_task_id) : parent
    deny(actor === 'owner' || !root.lead_id || actor === root.lead_id)
    if (!child) conflict(!parent.team_history?.length && !root.members?.length && !root.lead_id &&
      !S.tasks.some(s => s.parent_task_id === parent.id && !s.handoff))
  }
  if (child) ok(q.title)
  if (child) {
    conflict(!parent.parent_task_id)
    const normalized = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
    conflict(
      !S.tasks.some(
        (t) =>
          t.parent_task_id === parent.id &&
          t.handoff &&
          !['cancelled', 'verified_complete'].includes(t.status) &&
          normalized(t.instructions) === normalized(q.scope),
      ),
    )
  } else if (h) {
    conflict(state !== 'offered' || manager)
    conflict(!['offered', 'accepted'].includes(state) || !same(h.to, q.recipient))
  }
  const ancestors = parent.parent_task_id ? [find(S.tasks, parent.parent_task_id), parent] : [parent]
  for (const a of ancestors) {
    deny(
      !same(a.created_by, q.recipient) &&
        !a.handoff?.history.some((e) => e.event === 'offered' && same(e.actor, q.recipient)),
    )
  }
  if (!child) conflict(!parent.resume && !parent.input)
  // Bind approval to the actual child directory and inherited options before saving.
  let target = null
  const bind = (task: any) => {
    if (q.worker) target = worker(task, q.worker)
  }
  if (!child) bind(parent)
  const t = child
    ? create({ parent_task_id: parent.id, title: q.title, instructions: q.scope,
        ...q.worker, stage_only: true }, actor, bind).task
    : parent
  const history = t.handoff?.history || []
  if (t.handoff) record(t, actor, 'superseded', { previous: state })
  t.handoff = {
    version: 1,
    origin: S.owner.origin,
    from: actor,
    to: q.recipient,
    role: q.role,
    scope: q.scope,
    revision: child ? 1 : q.revision + 1,
    status: 'offered',
    history,
    worker: target,
  }
  record(t, actor, 'offered', { ...event, scope: scope(t) })
  notice('handoff', 'New coordinator assignment', t.id, q.role)
  Object.assign(S.notifications[0], { recipient: q.recipient, revision: t.handoff.revision })
  return { task_id: t.id, revision: t.handoff.revision, status: 'offered' }
}

// A disconnected device may reconnect after the grant has expired. Never
// replay the launch under a later assignment or after authority is lost.
export function deliverable(m: any) {
  if (!['launch_run', 'resume_run', 'send_input'].includes(m.type)) return true
  const t = S.tasks.find((t) => t.id === m.task_id)
  if (!t?.handoff) return !!t
  return (
    approval(t).status === 'Approved' &&
    t.runs.some((r) => r.id === m.run_id && r.handoff_revision === t.handoff.revision)
  )
}

export function reconcileRevocations() {
  for (const t of S.tasks) {
    const h = t.handoff
    if (!h || !['offered', 'accepted'].includes(h.status) || status(t) !== 'revoked') continue
    h.status = 'revoked'
    record(t, 'system', 'revoked')
  }
}
