import { nativeAllowed } from './access.ts'
import { labels, labelFilters, matchesLabels } from './labels.ts'
import { active, assignRouting, routingFields, notifyRoute } from './routing.ts'
import { visible } from './handoff.ts'
import { S, clock, deny, find, id, iso, notice, ok } from './core.ts'
import { z } from 'zod'

const key = z.string().regex(/^[a-z]{1,6}_[0-9a-f]{32}$/)
const text = z.string().trim().min(1).max(16000)
const fields = { title: text.max(256), description: text, criteria: text }
const target = { goal_id: key }
const edit = { ...target, revision: z.number().int().positive() }
const task = { ...edit, task_id: key }
const member = { ...edit, coordinator_id: key }
const paging = {
  cursor: z
    .string()
    .regex(/^\d{1,10}$/)
    .optional(),
  limit: z.number().int().min(1).max(200).optional(),
}
export const goalSchemas = {
  search_goals: { ...paging, ...labelFilters, text: text.optional(), status: text.optional(), mine: z.boolean().optional() },
  get_goal: { ...target, ...paging },
  set_goal_routing: { ...edit, ...routingFields },
  update_goal: { ...edit, ...fields },
  add_goal_member: member,
  remove_goal_member: member,
  assign_goal_task: { ...task, coordinator_id: key.nullable() },
  add_goal_progress: { ...edit, note: text },
  finish_goal: { ...edit, evidence: text, exception: text.optional() },
  verify_goal: edit,
  reopen_goal: { ...edit, reason: text },
}

const eligible = (g: any) => !g.revoked && g.expires > clock() && g.scope === 'atc:write'
const done = (t: any) =>
  ['worker_reported_complete', 'complete_unverified', 'verified_complete', 'cancelled'].includes(t.status)
const conflict = (v: any) => ok(v, 'conflict', 409)
function record(g: any, actor: string, kind: string, data: any = {}, t?: any) {
  const at = iso()
  g.updated_at = at
  g.events.push({
    sequence: g.events.length + 1,
    created_at: at,
    actor,
    kind,
    ...(t
      ? { task_id: t.id, title: t.title, status: t.status, device_id: t.device_id, profile_id: t.profile_id }
      : {}),
    ...data,
  })
}
export function linkedGoals(t: any) {
  return S.goals.filter((g) => g.links.some((l) => l.task_id === t.id))
}
// The initial goal follows the task's outcome. Custom criteria require separate verification.
export function initGoal(t:any, goals = S.goals, title?:string) {
  const at = iso()
  const g = {
    id:id('goal'), title:title || t.title, description:title || t.title,
    criteria:title || t.title, follows_task:!title,
    created_by:t.created_by, created_at:at, updated_at:at, revision:1,
    status:t.status==='verified_complete' ? 'verified_complete' : 'active',
    members:[],
    links:[{task_id:t.id,coordinator_id:null}], events:[],
  }
  record(g, title ? t.created_by : 'system', title ? 'goal_set' : 'goal_from_task', {}, t)
  goals.push(g)
}
export function migrateTaskGoals(data=S) {
  const parents=new Set(data.tasks.filter(t=>!t.parent_task_id).map(t=>t.id))
  const linked=new Set<string>()
  for (const g of data.goals) {
    ok(g.links.length<=1,'incompatible_goal_links')
    for (const l of g.links) {
      ok(!linked.has(l.task_id),'incompatible_goal_links')
      linked.add(l.task_id)
    }
  }
  for (const t of data.tasks) {
    ok(!t.parent_task_id || parents.has(t.parent_task_id),'invalid_parent')
    t.kind=t.parent_task_id?'subtask':'main'
    if (!linked.has(t.id)) initGoal(t,data.goals)
  }
}
// Derive responsibility on every read so replacing a lead cannot leave a stale grant.
export function goalMember(g:any, actor:string) {
  if (actor==='owner' || g.members.includes(actor)) return true
  const t=S.tasks.find(x=>x.id===g.links[0]?.task_id)
  if (!t || t.handoff) return false
  const root=t.parent_task_id ? S.tasks.find(x=>x.id===t.parent_task_id) : t
  return actor===(t.delegate_id || root?.lead_id || root?.created_by)
}
export function canSeeGoal(g:any,actor:string) {
  if(actor==='owner') return true
  return goalMember(g,actor) && g.links.length===1 && g.links.every(l=>readable(l,actor) &&
    nativeAllowed(actor,'get_task',l) && nativeAllowed(actor,'get_goal',l))
}
export function taskGoal(t:any, actor:string, children:any[]=[]) {
  const g=linkedGoals(t)[0]
  if (!g || !canSeeGoal(g,actor)) return
  const count = children.filter(c=>c.status!=='cancelled')
  return {id:g.id,title:g.title,status:g.status,needs_review:g.needs_review,
    criteria:g.criteria, note:g.events.findLast(e=>e.kind==='add_goal_progress')?.note,
    reports:(t.progress || []).filter(p=>p.kind==='progress').length,
    verified:count.filter(c=>c.status==='verified_complete').length, total:count.length}
}
export function taskEvent(t: any, kind: string, actor = 'system', data: any = {}) {
  for (const g of linkedGoals(t)) {
    record(g, actor, kind, data, t)
    if (kind==='status' && t.status==='verified_complete' && g.follows_task && g.status==='active') {
      g.status='verified_complete'
      g.revision++
    }
    if (kind === 'task_deleted') {
      g.links = g.links.filter((l) => l.task_id !== t.id)
      g.revision++
    }
    const regression = kind === 'task_deleted' || !done(t) || (kind === 'status' && t.status === 'cancelled')
    if (g.status !== 'active' && regression && !g.needs_review) {
      g.needs_review = true
      notice('goal', 'Goal needs review', g.id, g.title)
    }
  }
}
// A task can move into restricted handoff scope after it was linked.
function readable(row: any, actor: string) {
  if (!row.task_id || actor === 'owner') return true
  const t = S.tasks.find(t => t.id === row.task_id)
  return !!t && visible(t, actor)
}
export function summary(g: any, actor = 'owner') {
  const { events, ...info } = g
  const links = g.links.filter(l => readable(l, actor))
  return { ...info, links, open_count: links.filter((l) => !done(find(S.tasks, l.task_id))).length }
}
function detail(g: any, actor: string, q: any) {
  const end = Math.min(Number(q.cursor ?? g.events.length), g.events.length)
  const start = Math.max(0, end - (q.limit || 50))
  const coordinators = S.grants.filter(eligible).map(({ id, name }) => ({ id, name }))
  const links = g.links.filter(l => readable(l, actor)).map((l) => {
    const t = find(S.tasks, l.task_id)
    return {
      ...l,
      ...labels(t),
      title: t.title,
      status: t.status,
      device_id: t.device_id,
      profile_id: t.profile_id,
      orphaned: !!l.coordinator_id && !coordinators.some((c) => c.id === l.coordinator_id),
    }
  })
  const events = g.events
    .slice(start, end)
    .filter(e => readable(e, actor))
    .reverse()
    .map((e) => {
      if (!e.progress_id) return e
      const report = S.tasks.find((t) => t.id === e.task_id)?.progress.find((p) => p.id === e.progress_id)
      return { ...e, report: actor !== 'owner' && report?.private ? undefined : report }
    })
  return {
    goal: { ...summary(g, actor), links },
    actor,
    coordinators,
    ...(actor === 'owner' ? { routing_options: S.grants.filter(active).map(({id,name})=>({id,name})) } : {}),
    events,
    next_cursor: start ? String(start) : null,
  }
}
export function editable(actor: string, q: any) {
  const g = find(S.goals, q.goal_id)
  deny(canSeeGoal(g, actor))
  conflict(g.revision === q.revision && g.status === 'active')
  return g
}
export function goalTool(actor: string, name: string, q: any) {
  if (name === 'search_goals') {
    const all = S.goals
      .filter(g => {
        if (!canSeeGoal(g,actor)) return false
        if (q.status && g.status !== q.status) return false
        const links = g.links.filter(l => readable(l, actor))
        if (q.mine && !links.some(l => l.coordinator_id === actor)) return false
        const text = q.text?.toLowerCase()
        const goalMatch = !text || [g.title, g.description, g.criteria].join(' ').toLowerCase().includes(text)
        if (goalMatch && !q.work_types?.length && !q.skill_tags?.length) return true
        return links.some(l => {
          const t = find(S.tasks, l.task_id)
          return matchesLabels(t, q) && (goalMatch ||
            [t.title, t.work_type, ...(t.skill_tags ?? [])].join(' ').toLowerCase().includes(text))
        })
      })
      .reverse()
    const start = Number(q.cursor || 0),
      end = start + (q.limit || 50)
    return { goals: all.slice(start, end).map(g => summary(g,actor)), next_cursor: end < all.length ? String(end) : null }
  }
  const g = find(S.goals, q.goal_id)
  deny(canSeeGoal(g,actor))
  if (name === 'get_goal') return detail(g, actor, q)
  const owner = actor === 'owner'
  deny(owner || goalMember(g,actor))
  conflict(q.revision === g.revision)
  const { goal_id, revision, ...data } = q
  if (name === 'verify_goal' || name === 'reopen_goal') {
    deny(owner)
    if (name === 'verify_goal') {
      conflict(g.status === 'complete_unverified' && !g.needs_review && !summary(g).open_count)
      g.status = 'verified_complete'
    } else {
      conflict(g.status !== 'active')
      g.status = 'active'
      g.needs_review = false
      delete g.evidence
      delete g.exception
    }
  } else {
    editable(actor, q)
    const c = q.coordinator_id
    switch (name) {
      case 'set_goal_routing':
        deny(owner)
        assignRouting(g, q)
        if (g.routing) notifyRoute(g, 'Goal communication assignment changed')
        for (const t of S.tasks)
          if (!t.routing && g.links.some(l => l.task_id === t.id || l.task_id === t.parent_task_id))
            notifyRoute(t, 'Goal communication assignment changed')
        break
      case 'update_goal':
        g.follows_task=false
        Object.assign(g, data)
        break
      case 'add_goal_member':
        deny(owner)
        deny(eligible(find(S.grants, c)))
        conflict(!g.members.includes(c))
        g.members.push(c)
        notice('goal', 'Coordinator added to ' + g.title, g.id, find(S.grants, c).name)
        break
      case 'remove_goal_member':
        deny(owner)
        conflict(g.members.includes(c) && !g.links.some((l) => l.coordinator_id === c))
        g.members = g.members.filter((x) => x !== c)
        break
      case 'assign_goal_task': {
        deny(owner)
        const t = find(S.tasks, q.task_id)
        const l = g.links.find((x) => x.task_id === t.id)
        conflict(l)
        data.previous_coordinator = l.coordinator_id
        if (c) deny(g.members.includes(c) && eligible(find(S.grants, c)))
        conflict(c !== l.coordinator_id)
        l.coordinator_id = c
        notice('goal', t.title + ' → ' + (c ? find(S.grants, c).name : 'Unassigned'), g.id, g.title)
        record(g, actor, name, data, t)
        g.revision++
        return { goal: summary(g, actor) }
      }
      case 'add_goal_progress':
        break
      case 'finish_goal':
        conflict(!summary(g).open_count)
        ok(
          q.exception ||
            (g.links.length && !g.links.some((l) => find(S.tasks, l.task_id).status === 'cancelled')),
        )
        g.status = 'complete_unverified'
        g.evidence = q.evidence
        g.exception = q.exception
        notice('goal', 'Finished (unverified)', g.id, g.title)
        break
      default:
        deny(false)
    }
  }
  record(g, actor, name, data)
  g.revision++
  return { goal: summary(g, actor) }
}
