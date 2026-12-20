import { z } from 'zod'
import { S, clock, deny, hash, id, iso, ok } from './core.ts'
import { visible, status } from './handoff.ts'

const key = z.string().regex(/^[a-z]{1,6}_[0-9a-f]{32}$/)
const task = { task_id: key }
const request = { ...task, request_id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }
const text = z.string().trim().min(1).max(4000)
const revision = z.number().int().nonnegative()
const question = { ...request, question_id: key, revision }
export const ownerTools = new Set([
  'configure_discussion',
  'record_private_decision',
  'list_private_questions',
])
export const discussionSchema = {
  configure_discussion: { ...task, revision, lead: key.nullable(), participants: z.array(key).max(24) },
  list_private_questions: task,
  record_private_decision: {
    ...request,
    question_id: key,
    answer: z.enum(['approve', 'decline']),
    clarify_revision: revision.optional(),
    change_revision: revision.optional(),
  },
  discussion_inbox: {},
  read_discussion: {
    ...task,
    after: key.nullable().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  },
  acknowledge_discussion: { ...task, through: key },
  post_discussion: { ...request, body: text, mentions: z.array(key).max(24).default([]) },
  open_private_question: { ...request, prompt: text.max(500), asker: key, backup: key.optional() },
  follow_up_question: question,
}

type Message = {
  id: string
  author: string
  created_at: string
  body: string
  mentions: string[]
  question_id?: string
}
type Decision = {
  revision: number
  kind: 'answer' | 'conflict' | 'clarify' | 'change'
  answer: string
}
type Question = {
  history?: Decision[]
  backup_after?: number
  reserved_by?: string
  id: string
  prompt: string
  asker: string
  backup?: string
  revision: number
  state: 'pending' | 'conflict' | 'resolved' | 'answered'
  answer?: string
}
type Thread = {
  origin: string
  revision: number
  lead: string
  participants: string[]
  messages: Message[]
  receipts: Record<string, number>
  questions: Question[]
  retries: Record<string, { digest: string; id: string }>
}
function thread(taskId: string): Thread | undefined {
  const d = S.discussions?.[taskId]
  if (d && d.origin === S.owner?.origin) return d
}
export function blocked(taskId: string) {
  return thread(taskId)?.questions.some((q) => q.state === 'conflict')
}
function eligible(t: any, actor: string, write = false) {
  const origin = S.owner?.origin
  const g = S.grants.find(
    (g) => g.id === actor && !g.revoked && g.expires > clock() && g.resource === origin + '/mcp',
  )
  return !!(
    origin &&
    g &&
    (g.scope === 'atc:write' || (!write && g.scope === 'atc:read')) &&
    S.clients.some(
      (c) =>
        c.client_id === g.client_id &&
        c.origin === origin &&
        !c.revoked_at &&
        (!c.scope || c.scope.split(' ').includes(g.scope)),
    ) &&
    visible(t, actor) &&
    (!t.handoff || actor !== t.handoff.to || status(t) === 'accepted')
  )
}
function member(t: any, d: Thread, actor: string, write = false) {
  return (actor === d.lead || d.participants.includes(actor)) && eligible(t, actor, write)
}
const grace = 5 * 60_000
function reservation(t: any, d: Thread, row: Question, actor: string) {
  // Legacy questions have a creation event but no explicit deadline.
  const deadline =
    row.backup_after ??
    Date.parse(d.messages.findLast((m) => m.question_id === row.id)?.created_at || '') + grace
  const due = clock() >= deadline
  const active = member(t, d, row.asker, true)
  const available =
    row.state === 'pending' &&
    member(t, d, actor, true) &&
    (actor === row.asker
      ? !row.reserved_by || due
      : actor === row.backup && (due || (!active && row.reserved_by !== actor)))
  return { can_follow_up: available, backup_after: deadline }
}
const conflict = (value: any) => ok(value, 'conflict', 409)
// Defense in depth for pasted credentials. Never persist raw request bodies or keys.
function clean(value: string) {
  const body = value
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
  ok(body && body.length <= 4000)
  if (
    /-----BEGIN .*PRIVATE KEY|\b(?:bearer|basic)\s+\S|(?:password|passwd|secret|token|api[_ -]?key|authorization|cookie|credential)["']?\s*[:=]|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{8,}|\w+:\/\/[^\s/]+@|[\w-]{32,}/i.test(
      body,
    )
  )
    return '[redacted]'
  return body
}
function unread(d: Thread, actor: string) {
  const messages = d.messages.slice(d.receipts[actor] || 0).filter((m) => m.author !== actor)
  return { unread: messages.length, mentions: messages.filter((m) => m.mentions.includes(actor)).length }
}
export function discussion(actor: string, name: string, q: any, pause: (t: any) => void) {
  if (ownerTools.has(name)) deny(actor === 'owner')
  else deny(actor !== 'owner')
  if (name === 'discussion_inbox')
    return {
      threads: S.tasks.flatMap((t) => {
        const d = thread(t.id)
        return d && member(t, d, actor) ? [{ task_id: t.id, ...unread(d, actor) }] : []
      }),
    }
  const t = S.tasks.find((t) => t.id === q.task_id)
  let d = thread(q.task_id)
  if (name === 'list_private_questions') {
    ok(t, 'not_found', 404)
    return {
      questions: d?.questions || [],
      revision: d?.revision || 0,
      lead: d?.lead || '',
      participants: d?.participants || [],
      candidates: S.grants.filter((g) => eligible(t, g.id)).map((g) => g.id),
    }
  }
  if (name === 'configure_discussion') {
    ok(t, 'not_found', 404)
    conflict(!S.discussions?.[t.id] || !!d)
    conflict((d?.revision || 0) === q.revision)
    deny(
      q.lead
        ? eligible(t, q.lead, true) && q.participants.every((a) => eligible(t, a))
        : d && !q.participants.length,
    )
    ok(new Set([q.lead, ...q.participants]).size === q.participants.length + 1)
    S.discussions ??= {}
    d ??= {
      origin: S.owner.origin,
      revision: 0,
      lead: q.lead,
      participants: [],
      messages: [],
      receipts: {},
      questions: [],
      retries: {},
    }
    d.lead = q.lead || ''
    d.participants = q.participants
    d.revision++
    S.discussions[t.id] = d
    return { revision: d.revision }
  }
  ok(t && d && (actor === 'owner' || member(t, d, actor)), 'not_found', 404)

  if (name === 'read_discussion' || name === 'acknowledge_discussion') {
    const cursor = q.through || q.after
    const offset = cursor ? d.messages.findIndex((m) => m.id === cursor) + 1 : 0
    conflict(!cursor || offset)
    const seen = d.receipts[actor] || 0
    if (q.through) {
      d.receipts[actor] = Math.max(offset, seen)
      return { through: d.messages[d.receipts[actor] - 1].id }
    }
    const start = q.after === undefined ? seen : offset
    const messages = d.messages.slice(start, start + (q.limit || 30))
    return {
      untrusted_plain_text: true,
      lead: d.lead,
      participants: d.participants.filter((a) => member(t, d!, a)),
      messages,
      next_cursor: messages.at(-1)?.id || d.messages[start - 1]?.id || null,
      has_more: start + messages.length < d.messages.length,
      questions: d.questions.map(({ history, ...row }) => ({
        ...row,
        ...reservation(t, d!, row, actor),
      })),
      ...unread(d, actor),
    }
  }
  deny(actor === 'owner' || member(t, d, actor, true))
  const retry = hash(JSON.stringify([actor, q.request_id]))
  const digest = hash(JSON.stringify([name, q]))
  const prior = d.retries[retry]
  if (prior) {
    conflict(prior.digest === digest)
    return { id: prior.id }
  }
  // A posting limit must never lock the owner out of clarification.
  if (actor !== 'owner') conflict(Object.keys(d.retries).length < 10000)
  function record(result: string) {
    d!.retries[retry] = { digest, id: result }
    return { id: result }
  }
  function append(body: string, mentions: string[], question_id?: string) {
    const message = { id: id('msg'), author: actor, body, mentions, created_at: iso(), question_id }
    d!.messages.push(message)
    return message.id
  }
  if (name === 'post_discussion') {
    deny(q.mentions.every((a) => member(t, d!, a)))
    return record(append(clean(q.body), [...new Set<string>(q.mentions)]))
  }
  if (name === 'open_private_question') {
    deny(actor === d.lead)
    const prompt = clean(q.prompt).replace(/\s+/g, ' ')
    ok(prompt !== '[redacted]' && prompt.length <= 500)
    const same = d.questions.find((x) => x.prompt.toLowerCase() === prompt.toLowerCase())
    if (same) return record(same.id)
    conflict(d.questions.length < 50)
    deny(member(t, d, q.asker, true) && (!q.backup || (q.backup !== q.asker && member(t, d, q.backup, true))))
    const question: Question = {
      id: id('qst'),
      prompt,
      asker: q.asker,
      backup: q.backup,
      backup_after: clock() + grace,
      revision: 1,
      state: 'pending',
    }
    d.questions.push(question)
    append('Private question pending', [q.asker], question.id)
    return record(question.id)
  }
  const row = d.questions.find((x) => x.id === q.question_id)
  ok(row, 'not_found', 404)
  if (name === 'follow_up_question') {
    conflict(row.state === 'pending' && row.revision === q.revision)
    // No await between the revision check and mutation in the single coordinator.
    deny(reservation(t, d, row, actor).can_follow_up)
    if (actor === row.backup && !member(t, d, row.asker, true)) {
      row.asker = actor
      delete row.backup
    }
    row.reserved_by = actor
    row.backup_after = clock() + grace
    row.revision++
    append('Private follow-up reserved', [actor], row.id)
    return record(row.id)
  }
  deny(name === 'record_private_decision' && actor === 'owner')
  // Only explicit owner clarification can settle a conflict. Never invoke
  // assignment, worker-answer or approval APIs from a discussion.
  ok(q.clarify_revision === undefined || q.change_revision === undefined)
  let kind: Decision['kind']
  if (q.clarify_revision !== undefined) {
    conflict(row.state === 'conflict' && row.revision === q.clarify_revision)
    kind = 'clarify'
  } else if (q.change_revision !== undefined) {
    conflict(!!row.answer && row.revision === q.change_revision)
    if (row.answer === q.answer) return record(row.id)
    kind = 'change'
  } else {
    if (row.answer === q.answer || row.state === 'conflict') return record(row.id)
    kind = row.answer ? 'conflict' : 'answer'
  }
  // Keep prior answers in the owner view only. Seed a known pre-upgrade answer
  // without inventing an answer for a legacy unresolved conflict.
  row.history ??= row.answer ? [{ revision: row.revision, kind: 'answer', answer: row.answer }] : []
  row.revision++
  row.history.push({ revision: row.revision, kind, answer: q.answer })
  row.state = kind === 'conflict' ? 'conflict' : kind === 'answer' ? 'answered' : 'resolved'
  if (kind === 'conflict') delete row.answer
  else row.answer = q.answer
  append('Owner decision ' + row.state, [], row.id)
  const result = record(row.id)
  if (row.state === 'conflict') pause(t)
  return result
}

// A checkpoint grants no additional access to a thread, including after a handoff.
export function checkpointQuestions(t: any, actor: string) {
  const d = thread(t.id)
  if (!d || (actor !== 'owner' && !member(t, d, actor))) return
  return d.questions.filter(q => q.state === 'pending' || q.state === 'conflict')
    .map(({ id, state, revision }) => ({ id, state, revision }))
}
