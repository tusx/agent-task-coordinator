// Server-observed, authenticated metadata only. Never infer process exit from silence.
export type HarnessSnapshot = {
  readonly device: string
  readonly connection: string
  readonly sequence: number
  readonly observedMs: number
  readonly runs: ReadonlySet<string>
}
export type RunObservation =
  | { kind: 'active' }
  | { kind: 'unknown'; reason: 'device_unreachable' | 'no_fresh_snapshot' | 'start_unconfirmed' | 'missing_once' }
  | { kind: 'stopped'; reason: 'exit_reported' | 'question_parked' | 'harness_disappeared' }

export function observeHarness(input: {
  readonly run: string
  readonly device: string
  readonly connection: string
  readonly nowMs: number
  readonly freshForMs: number
  readonly online: boolean
  readonly startConfirmedBeforeMs: number | null
  readonly terminal: 'exit_reported' | 'question_parked' | null
  readonly snapshots: readonly HarnessSnapshot[]
}): RunObservation {
  if (input.terminal) return { kind: 'stopped', reason: input.terminal }
  if (!input.online) return { kind: 'unknown', reason: 'device_unreachable' }
  if (input.startConfirmedBeforeMs === null)
    return { kind: 'unknown', reason: 'start_unconfirmed' }
  const window = input.snapshots.filter(s =>
    s.device === input.device && s.connection === input.connection &&
    Number.isSafeInteger(s.sequence) && s.sequence >= 0 &&
    Number.isFinite(s.observedMs) && s.observedMs > input.startConfirmedBeforeMs! &&
    s.observedMs <= input.nowMs && s.observedMs >= input.nowMs - input.freshForMs,
  ).sort((a,b) => b.sequence - a.sequence)
  const latest = window[0]
  if (!latest) return { kind: 'unknown', reason: 'no_fresh_snapshot' }
  // An authenticated connection must not report two different representations
  // for the same sequence. If that occurs, do not infer a stop.
  if (window.some(s => s.sequence === latest.sequence &&
      s.runs.has(input.run) !== latest.runs.has(input.run)))
    return { kind: 'unknown', reason: 'no_fresh_snapshot' }
  if (latest.runs.has(input.run)) return { kind: 'active' }
  const previous = window.find(s => s.sequence < latest.sequence)
  if (!previous || previous.observedMs >= latest.observedMs || previous.runs.has(input.run) ||
      window.some(s => s.sequence === previous.sequence && s.runs.has(input.run)))
    return { kind: 'unknown', reason: 'missing_once' }
  return { kind: 'stopped', reason: 'harness_disappeared' }
}

const recent = new Map<string, HarnessSnapshot[]>()
const idPattern = /^run_[0-9a-f]{32}$/

// Called only on the coordinator's authenticated device socket. Null and values
// that are missing or invalid mean unknown, not an empty worker inventory.
export function recordHarnessSnapshot(device: string, connection: string, sequence: number,
  observedMs: number, ids: unknown) {
  const old = recent.get(device) || []
  if (!Array.isArray(ids) || ids.length > 256 ||
      ids.some(x => typeof x !== 'string' || !idPattern.test(x)) ||
      new Set(ids).size !== ids.length) {
    if (old.length) recent.delete(device)
    return
  }
  const previous = old[0]?.connection === connection ? old : []
  recent.set(device, [
    { device, connection, sequence, observedMs, runs: new Set<string>(ids) },
    ...previous,
  ].slice(0, 3))
}
export function clearHarnessSnapshots(device: string, connection: string) {
  if (recent.get(device)?.[0]?.connection === connection) recent.delete(device)
}
export function observeTrackedHarness(run: string, device: string, nowMs: number,
  startConfirmedBeforeMs: number | null, online: boolean) {
  const snapshots = recent.get(device) || []
  return observeHarness({run, device, connection: snapshots[0]?.connection || '',
    nowMs, freshForMs: 90_000, startConfirmedBeforeMs, online, terminal: null, snapshots})
}
