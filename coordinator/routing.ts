import { S, clock, deny, notice, ok } from './core.ts'
import { z } from 'zod'

const key = z.string().regex(/^[a-z]{1,6}_[0-9a-f]{32}$/)
export const routingFields = { lead: key.nullable(), companions: z.array(key).max(100) }
export const active = (g: any) =>
  g.scope === 'atc:write' &&
  !g.revoked &&
  g.expires > clock() &&
  g.resource === S.owner?.origin + '/mcp' &&
  S.clients.some(
    (c) =>
      c.client_id === g.client_id &&
      c.origin === S.owner.origin &&
      !c.revoked_at &&
      (!c.scope || c.scope.split(' ').includes(g.scope)),
  )
const valid = (id: string) => S.grants.some((g) => g.id === id && active(g))
export function assignRouting(target: any, q: any) {
  const ids = [q.lead, ...q.companions].filter(Boolean)
  ok(new Set(ids).size === ids.length)
  deny(ids.every(valid))
  if (ids.length) target.routing = { lead: q.lead, companions: q.companions }
  else delete target.routing
}

// Resolve at read and delivery time. A revoked lead never promotes a companion.
export function route(t: any) {
  if (t.handoff) return
  const parent = t.parent_task_id && S.tasks.find((x) => x.id === t.parent_task_id)
  if (parent?.handoff) return
  let source = t.routing ? t : parent?.routing ? parent : null
  if (!source) {
    const goals = S.goals.filter(
      (g) =>
        g.status === 'active' &&
        g.routing &&
        g.links.some((l) => l.task_id === t.id || (parent && l.task_id === parent.id)),
    )
    if (goals.length > 1) return { conflict: true, lead: null, companions: [] }
    source = goals[0]
  }
  if (!source) return
  const { lead, companions } = source.routing
  return {
    source: source.id,
    lead: lead && valid(lead) ? lead : null,
    companions: companions.filter(valid),
    inactive: [lead, ...companions].filter((x) => x && !valid(x)),
  }
}
export function recipients(t: any) {
  const r = route(t)
  return r ? [r.lead, ...r.companions].filter(Boolean) : []
}
export function notifyRoute(t: any, title: string, body = '', actor = 'system') {
  const r = route(t)
  if (!r) return
  notice('coordination', r.conflict ? 'Choose task coordinators · multiple goals' : title, t.id, body)
  Object.assign(S.notifications[0], { recipients: ['owner', ...recipients(t)], actor })
}
