import { z } from 'zod'
import { S, activity, iso, notice, ok, find, save } from './core.ts'
import { liveRequest } from './channel.ts'

const plain = z
  .string()
  .max(32768)
  .refine((v) => Buffer.byteLength(v) <= 32768 && !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(v))
  .transform((v) =>
    v.replace(
      /(?:bearer\s+|(?:authorization|cookie|api[_-]?key|password|token|secret)["']?\s*[:=]\s*["']?)[^\n]+|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|eyJ)[a-z0-9_.-]{6,}/gi,
      '[hidden]',
    ),
  )
const snapshot = z.strictObject({
  snapshot_at: z.iso.datetime(),
  last_output_at: z.iso.datetime().nullable(),
  rows: z.number().int().min(1).max(200),
  columns: z.number().int().min(1).max(500),
  process_state: z.enum(['running', 'exited']),
  idle: z.boolean(),
  possibly_waiting: z.boolean(),
  screen: plain,
  tail: plain,
})

// Separate from task objects, which are returned to read-only clients.
export function recordTerminal(entry: any) {
  const log = (S.terminal_log ??= [])
  log.unshift(entry)
  const sizes = new Map<string, number>()
  let total = 2
  S.terminal_log = log.filter((row) => {
    const bytes = Buffer.byteLength(JSON.stringify(row)) + 1
    const size = (sizes.get(row.task_id) || 2) + bytes
    sizes.set(row.task_id, size)
    if (size > 1024 * 1024) return false
    total += bytes
    return total <= 16 * 1024 * 1024
  })
}
export function finalSnapshot(t: any, r: any, value: any) {
  const parsed = snapshot.safeParse(value)
  if (parsed.success && parsed.data.process_state === 'exited')
    recordTerminal({
      task_id: t.id,
      run_id: r.id,
      at: iso(),
      actor: 'device',
      kind: 'exit',
      outcome: 'captured',
      snapshot: parsed.data,
    })
}
export function waiting(t: any, r: any, p: any) {
  if (
    r.state !== 'running' ||
    !Number.isSafeInteger(p.episode) ||
    p.episode <= (r.wait_episode || 0) ||
    !['prompt', 'menu'].includes(p.evidence)
  )
    return
  r.wait_episode = p.episode
  notice(
    'terminal',
    'Worker possibly waiting for terminal input',
    t.id,
    'Run ' + r.id + ' displayed a possible ' + p.evidence + '. Inspect before acting.',
    r.id,
  )
}
export async function terminalTool(actor: string, name: string, q: any) {
  const t = find(S.tasks, q.task_id)
  const r = q.run_id ? find(t.runs, q.run_id) : t.runs.findLast((run) => !run.investigation)
  ok(r, 'terminal_no_run', 409)
  const d = find(S.devices, r.device_id)
  const line = name === 'send_input'
  const input = line || name === 'send_terminal_input'
  const kind = line
    ? 'text+enter'
    : input
      ? [q.text && 'text', ...(q.keys || [])].filter(Boolean).join('+')
      : 'snapshot'
  const identity = { task_id: t.id, run_id: r.id }
  const active = () => r.state === 'running' && !['cancelled', 'verified_complete'].includes(t.status)
  activity(actor, name, t.id, r.id + ' ' + kind + ' requested')
  save()
  const reply = active()
    ? await liveRequest(
        d,
        t.id,
        r.id,
        line ? 'terminal_line' : input ? 'terminal_input' : 'terminal_snapshot',
        input ? { text: q.text, keys: q.keys } : {},
      )
    : { outcome: 'finished' }
  ok(S.tasks.includes(t) && S.devices.includes(d), 'terminal_unavailable', 409)
  let outcome = [
    'offline',
    'unsupported',
    'busy',
    'finished',
    'delivery_unknown',
    'write_failed',
    'input_limit',
    'invalid_input',
  ].includes(reply.outcome)
    ? reply.outcome
    : 'delivery_unknown'
  const parsed = !input && reply.outcome === 'captured' && active() && snapshot.safeParse(reply.snapshot)
  const captured = parsed && parsed.success ? parsed.data : undefined
  if (captured) outcome = 'captured'
  if (input && reply.outcome === 'written') outcome = 'written'
  const log = () => (S.terminal_log || []).filter((row) => row.run_id === r.id && row.task_id === t.id)
  const image = !input && (captured || log().find((row) => row.snapshot)?.snapshot)
  if (image && !captured) outcome = 'stale_' + outcome
  recordTerminal({ ...identity, actor, at: iso(), kind, outcome, snapshot: captured })
  activity(actor, name + '_result', t.id, r.id + ' ' + kind + ' ' + outcome)
  save()
  const result = { ...identity, outcome, timestamp: iso(), run_state: r.state }
  if (input) {
    ok(outcome === 'written', 'terminal_' + outcome, 409)
    return line ? { ...result, task: t } : result
  }
  ok(image, 'terminal_' + outcome, 409)
  return {
    ...result,
    ...image,
    stale: !captured || image.process_state !== 'running',
    history: log()
      .slice(0, 32)
      .map(({ snapshot, ...metadata }) => metadata),
    previous: log()
      .filter((row) => row.snapshot && row.snapshot !== image)
      .slice(0, 3)
      .map((row) => row.snapshot),
  }
}
