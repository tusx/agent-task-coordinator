import { S } from './core.ts'
import { visible } from './handoff.ts'
import { route } from './routing.ts'
import { view } from './team.ts'

// A parent read cannot substitute for access to a restricted child.
export function included(child: any, actor: string) {
  if (child.deleted || child.deleted_at || !visible(child, actor)) return false
  if (actor === 'owner') return true
  const assignment = route(child)
  if (child.private || (assignment && assignment.lead !== actor && !assignment.companions.includes(actor)))
    return false
  if (child.batches?.some((b) => b.private)) {
    const scoped = view(child, actor)
    if (scoped.batches.length !== child.batches.length) return false
  }
  return true
}

export function activeParents(actor: string, tasks = S.tasks) {
  const ids = new Set<string>()
  for (const child of tasks) {
    if (!child.parent_task_id || child.status !== 'running') continue
    const run = child.runs?.findLast((r) => !r.investigation)
    if (run && !run.ended_at && ['sent', 'running'].includes(run.state) && included(child, actor))
      ids.add(child.parent_task_id)
  }
  return ids
}

export function publicProgress(p: any) {
  return p.kind !== 'log' && !p.private
}

export function timeline(parent: any, children: any[], before = '', limit = 50) {
  const seen = new Set<string>()
  const rows = [parent, ...children].flatMap((source) => {
    const child = source !== parent
    return (source.progress ?? []).flatMap((p, index) => {
      if (child && !publicProgress(p)) return []
      // Legacy append-only arrays may predate event IDs.
      const identity = source.id + '/' + (p.id || 'legacy-' + index)
      if (seen.has(identity)) return []
      seen.add(identity)
      const ms = Date.parse(p.created_at)
      const key = (Number.isFinite(ms) ? new Date(ms).toISOString() : '') + '/' + identity
      if (before && key >= before) return []
      const { id, run_id, kind, created_at, body, file_paths } = p
      return [
        {
          key,
          id,
          run_id,
          kind,
          created_at,
          body,
          file_paths,
          source_task_id: source.id,
          subtask_title: child ? source.title : null,
        },
      ]
    })
  })
  rows.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
  return { events: rows.slice(0, limit), next_cursor: rows.length > limit ? rows[limit - 1].key : null }
}
