type Json = any
const modelSettings = new Set(['model','reasoning_effort','service_tier'])
function canonical(v: Json): string {
  if (v === undefined) return 'undefined'
  if (!v || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '['+v.map(canonical).join(',')+']'
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}'
}
function stableExecution(p: Json) {
  const {version,created_at,model_policy,strict_verification,launch_defaults,...unchanged}=p
  const inert = Object.fromEntries(Object.entries(launch_defaults || {}).filter(([k])=>!modelSettings.has(k)))
  return canonical({...unchanged,launch_defaults:inert})
}
export function approvedReload(old: Json, next: Json, kind: string) {
  return !!old && !!next && old.version !== next.version && kind==='official_codex' &&
    old.adapter==='codex' && next.adapter==='codex' &&
    stableExecution(old)===stableExecution(next)
}
export function idleForReload(d: Json, tasks: Json[], now: number, maxAgeMs=45000) {
  const age=now-Date.parse(d.last_seen||'')
  return d.status==='online' && d.approved && !d.revoked && d.compatible===true &&
    age>=0 && age<=maxAgeMs && !(d.outbox||[]).length && !d.pending &&
    !tasks.some(t=>(t.runs||[]).some(r=>r.device_id===d.id &&
      ['sent','running','interrupting'].includes(r.state) && !r.ended_at))
}
export function eligibleReload(d: Json, profile: Json, record: Json, tasks: Json[], now: number) {
  const current=profile.versions.at(-1)
  const prior=profile.versions.find(v=>v.version===d.active?.[profile.id])
  return !profile.deleted && !profile.disabled && record?.approved_by==='owner' &&
    record.profile_id===profile.id && current?.version===record.version &&
    d.loaded?.[profile.id]===prior?.version &&
    approvedReload(prior,current,profile.kind) && idleForReload(d,tasks,now)
}
