import { active, assignRouting, notifyRoute, recipients, route } from './routing.ts'
import { S, clock, deny, find, iso, notice, ok } from './core.ts'

const root = (t: any) => (t.parent_task_id ? find(S.tasks, t.parent_task_id) : t)
const lead = (r: any) => r.lead_id ?? r.created_by
const member = (r: any, a: string) => a === lead(r) || !!r.members?.includes(a)
const responsible = (r: any, t: any, a: string) => a === lead(r) || (member(r, a) && a === t.delegate_id)
const closed = (t: any) => ['verified_complete', 'cancelled', 'complete_unverified'].includes(t.status)
export const ownerOnly = new Set([
  'set_task_routing',
  'replace_lead',
  'owner_reply',
  'mark_verified_complete',
])
export const teamActions = new Set([
  'set_task_routing',
  'post_coordination_update',
  'replace_lead',
  'set_member',
  'delegate_subtask',
  'post_message',
  'owner_reply',
])
export function visible(n: any, a: string) {
  if (!n.recipients) return true
  if (!n.recipients.includes(a)) return false
  if (a === 'owner') return true
  const t = S.tasks.find((t) => t.id === n.link)
  if (n.category === 'tool_access') return !!t && active(S.grants.find(g=>g.id===a) || {})
  if (n.category === 'coordination') {
    const target = t || S.goals.find((g) => g.id === n.link && g.status === 'active')
    return target && recipients(target).includes(a)
  }
  return t && member(root(t), a)
}
export function view(t: any, a: string) {
  const r = root(t)
  const { team_history, escalation, members, routing: assignment, ...ordinary } = t
  if (t.handoff) return ordinary
  const routing = route(t)
  if (routing && a === 'owner') ordinary.communication = routing
  else if (routing && recipients(t).includes(a)) {
    ordinary.communication = { ...routing, my_role: routing.lead === a ? 'lead' : 'companion' }
  }
  if (a !== 'owner' && !member(r, a)) {
    if (t.batches?.some((b: any) => b.private)) {
      ordinary.batches = t.batches.filter((b: any) => !b.private)
      delete ordinary.resume
    }
    return ordinary
  }
  return {
    ...ordinary,
    ...(a === 'owner' ? { owner_can_manage: r.created_by === 'owner' || lead(r) === 'owner' } : {}),
    team_history,
    escalation,
    ...(a === 'owner' && assignment ? { routing: assignment } : {}),
    lead_id: lead(r),
    members: r.members || [],
    my_id: a,
    ...(a === 'owner' || a === lead(r)
      ? { eligible: S.grants.filter(active).map(({ id, name }) => ({ id, name })) }
      : {}),
  }
}
export function authorize(t: any, a: string, name: string) {
  const r = root(t)
  const ownerManager = a === 'owner' && r.created_by === 'owner'
  if (ownerOnly.has(name)) deny(a === 'owner')
  if (name === 'mark_verified_complete' || name === 'get_task') return
  deny(!r.handoff)
  if (name === 'get_terminal_snapshot' || name === 'request_logs') {
    deny(a === 'owner' || responsible(r, t, a))
    return
  }
  if (t !== r) ok(!closed(r), 'conflict', 409)
  if (name === 'set_task_routing' || name === 'post_coordination_update') {
    ok(!closed(r) && !closed(t), 'conflict', 409)
    if (name === 'post_coordination_update')
      deny(recipients(t).includes(a) || (a === 'owner' && recipients(t).length))
    return
  }
  if (name === 'replace_lead') {
    ok(!closed(r), 'conflict', 409)
    return
  }
  if (name === 'review_dictionary' || name === 'save_dictionary_review' || name === 'edit_task_metadata' || name === 'replace_worker') deny(a === 'owner' || responsible(r, t, a))
  else if (name === 'create_subtask') deny(a === 'owner' || a === lead(r))
  else if (name === 'mark_complete_unverified' || name === 'set_member')
    deny(ownerManager || a === lead(r))
  else if (name === 'post_message') deny(member(r, a) || a === 'owner')
  else if (name !== 'owner_reply') deny(ownerManager || responsible(r, t, a))
  // Investigation validates its harness options before the final closed-state check in launch.
  if (name !== 'investigate_task') ok(!closed(r) && !closed(t), 'conflict', 409)
  if (name === 'assign_task' && t.delegate_id) ok(t.status === 'unassigned' || (t.staged && t.status === 'paused' && !t.runs.length), 'conflict', 409)
  if (t.escalation && !teamActions.has(name))
    deny(name === 'answer_questions' && a === lead(r) && t.escalation.stage === 'relay')
}
export function collaborate(t: any, a: string, name: string, q: any) {
  if (!teamActions.has(name)) return
  const r = root(t),
    target = q.coordinator_id
  let to: string | undefined,
    body = q.text || target,
    kind = q.kind || name
  if (target && !(name === 'set_member' && !q.enabled) && target !== 'owner')
    deny(S.grants.some((g) => g.id === target && active(g)))
  switch (name) {
    case 'post_coordination_update':
      notifyRoute(t, 'Coordination update from ' + a, q.text, a)
      return { delivered: true }
    case 'set_task_routing':
      assignRouting(t, q)
      body = JSON.stringify(t.routing || null)
      notifyRoute(t, 'Communication assignment changed')
      for (const child of S.tasks)
        if (child.parent_task_id === t.id && !child.routing)
          notifyRoute(child, 'Parent communication assignment changed')
      break
    case 'replace_lead':
      deny(r === t)
      body = lead(r) + ' → ' + target
      for (const child of S.tasks) {
        if (child.parent_task_id === r.id && [target, lead(r)].includes(child.delegate_id))
          delete child.delegate_id
      }
      r.lead_id = target
      r.members = (r.members || []).filter((x: string) => x !== target)
      to = target
      break
    case 'set_member':
      deny(r === t && target !== lead(r) && target !== 'owner')
      r.members = (r.members || []).filter((x: string) => x !== target)
      if (q.enabled) {
        r.members.push(target)
        to = target
      } else
        for (const sub of S.tasks)
          if (sub.parent_task_id === r.id && sub.delegate_id === target) delete sub.delegate_id
      kind = q.enabled ? 'joined' : 'removed'
      break
    case 'delegate_subtask':
      deny(t !== r && member(r, target))
      if (target === lead(r)) delete t.delegate_id
      else t.delegate_id = target
      to = target
      break
    case 'post_message':
      deny(responsible(r, t, a))
      if (kind === 'escalate' || kind === 'ask_owner') {
        const user = kind === 'ask_owner'
        deny(user ? a === lead(r) : a !== lead(r))
        ok(
          t.status === 'waiting_for_answers' && (!t.escalation || (user && t.escalation.stage === 'lead')),
          'conflict',
          409,
        )
        t.batches.at(-1).private = true
        t.escalation = { stage: user ? 'owner' : 'lead', batch_id: t.batches.at(-1).id }
        to = user ? 'owner' : lead(r)
      }
      break
    case 'owner_reply':
      ok(t.escalation?.stage === 'owner', 'conflict', 409)
      t.escalation.stage = 'relay'
      to = lead(r)
  }
  t.updated_at = iso()
  ;(t.team_history ??= []).push({ actor: a, kind, body, to, created_at: t.updated_at })
  notice('team', kind.replaceAll('_', ' '), t.id)
  S.notifications[0].recipients = to ? [to] : [lead(r), ...(r.members || [])]
  return { task: view(t, a) }
}
