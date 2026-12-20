import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { zipSync, unzipSync } from 'fflate'
import {
  S,
  version, dataVersion,
  save,
  settings,
  backupDir,
  activity,
  notice,
  deny,
  find,
  id,
  iso,
  clock,
  exportKey,
  replaceState,
  ok,
  profileSchema,
} from './core.ts'
import { sockets } from './devices.ts'
import { validateDictionary } from './dictionary.ts'
import { taskEvent, migrateTaskGoals } from './goals.ts'
import { removeTasks } from './tasks.ts'
import { reauth } from './auth.ts'
const digest = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const filename = (s: string) => {
  ok(/^bak_[a-f0-9]{32}$/.test(s))
  return backupDir + '/' + s + '.zip'
}
const max = 96 * 1024 * 1024
function snapshot(kind: string) {
  const name = id('bak'),
    file = filename(name)
  const body = Buffer.from(JSON.stringify(S)),
    key = exportKey()
  const manifest = Buffer.from(
    JSON.stringify({ version: dataVersion, format: 1, sha256: digest(body), key_sha256: digest(key), created_at: iso() }),
  )
  const data = zipSync({ 'manifest.json': manifest, 'state.json': body, key: key }, { level: 0 })
  ok(data.length < max, 'backup_too_large')
  fs.writeFileSync(file + '.part', data, { flag: 'wx', mode: 0o600, flush: true })
  fs.renameSync(file + '.part', file)
  const row = { id: name, kind, created_at: iso(), bytes: data.length, checksum: digest(data) }
  S.backups.unshift(row)
  activity('system', 'backup', name)
  if (kind === 'automatic') {
    const del = S.backups.filter((b) => b.kind === 'automatic').slice(S.settings.retention)
    for (const b of del) {
      fs.rmSync(filename(b.id), { force: true })
      S.backups = S.backups.filter((v) => v !== b)
    }
  }
  return row
}
function load(key: string) {
  const row = find(S.backups, key),
    data = fs.readFileSync(filename(row.id))
  ok(digest(data) === row.checksum, 'checksum_mismatch')
  return data
}
export function restore(zip: Buffer, origin: string) {
  ok(zip.length < max, 'backup_too_large')
  const names = ['state.json', 'key', 'manifest.json'],
    seen = new Set()
  const files = unzipSync(zip, {
    filter(info) {
      ok(
        names.includes(info.name) &&
          !seen.has(info.name) &&
          info.compression === 0 &&
          info.size === info.originalSize &&
          info.size < max,
        'invalid_backup',
      )
      seen.add(info.name)
      return true
    },
  })
  ok(seen.size === 3, 'invalid_backup')
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  ok(manifest.version === dataVersion && manifest.format === 1, 'incompatible_backup')
  ok(
    manifest.sha256 === digest(files['state.json']) && manifest.key_sha256 === digest(files.key),
    'checksum_mismatch',
  )
  const data = JSON.parse(Buffer.from(files['state.json']).toString())
  ok(
    data.version === dataVersion &&
      data.owner?.credential &&
      files.key.length === 32 &&
      Array.isArray(data.tasks) &&
      data.devices.every((x) => Array.isArray(x.outbox)),
    'invalid_backup',
  )
  settings.parse(data.settings)
  for (const p of data.profiles)
    for (const v of p.versions) {
      const { version, created_at, ...def } = v
      profileSchema.parse(def)
    }
  for (const key of [
    'profiles',
    'tasks',
    'devices',
    'clients',
    'activity',
    'notifications',
    'grants',
    'access',
    'refresh',
    'backups',
  ])
    ok(Array.isArray(data[key]), 'invalid_backup')
  validateDictionary(data)
  data.goals ??= []
  ok(Array.isArray(data.goals) && data.goals.every(g =>
    Array.isArray(g?.events) && Array.isArray(g.members) && Array.isArray(g.links) &&
    g.links.every(l => data.tasks.some(t => t.id === l.task_id))), 'invalid_backup')
  migrateTaskGoals(data)
  const paused = new Set<string>()
  const retained = S.backups.filter((row) => fs.existsSync(filename(row.id)))
  // A restore cannot reinstate a revoked or expired tool lease.
  if (S.toolAccess) data.toolAccess = {...S.toolAccess, requests:[], grants:[]}
  else delete data.toolAccess
  // A restored archive may contain stale write delegations. Preserve current owner grants only.
  for (const [key,record] of Object.entries<any>(data.defaultInstructions || {})) {
    ok(/^(workers|coordinators|[a-z]{1,6}_[a-f0-9]{32})$/.test(key) && typeof record?.text==='string' &&
      Buffer.byteLength(record.text)<=4096 && Number.isSafeInteger(record.revision),'invalid_backup')
    record.editors=S.defaultInstructions?.[key]?.editors || []
    record.revision=Math.max(record.revision,S.defaultInstructions?.[key]?.revision||0)+1
  }
  data.defaultInstructions??={}
  data.backups = retained
  for (const d of data.devices) {
    if (!d.revoked) d.status = d.approved ? 'offline' : 'pending'
    const live=S.devices.find(x=>x.id===d.id)
    d.wap_state={...d.wap_state,...live?.wap_state}
    if(d.profile_reload?.preset)delete d.profile_reload
    delete d.wap_request
    delete d.claim
    delete d.pending
    delete d.web_activation
    d.outbox = d.outbox.filter((m) => !['launch_run', 'resume_run', 'send_input'].includes(m.type))
  }
  for (const t of data.tasks)
    if (t.status === 'running') {
      t.status = 'paused'
      paused.add(t.id)
      t.reason = 'restored during work'
      for (const r of t.runs) if (['sent', 'running'].includes(r.state)) r.state = 'paused'
    }
  if (data.owner.origin !== origin) {
    for (const g of data.grants) g.revoked = true
    data.owner.origin = origin
  }
  replaceState(data, Buffer.from(files.key))
  for (const t of S.tasks) if (paused.has(t.id)) taskEvent(t, 'restored_paused')
  for (const c of sockets.values()) c.close(4002, 'restore')
  sockets.clear()
  activity('owner', 'restore')
  notice('backup', 'Backup restored', 'backups')
}
function problem(op: string) {
  activity('system', op + '_failed')
  notice('backup', op + ' failed', 'backups')
}
export function backup(ctx: any) {
  const { action, b, origin } = ctx
  if (action !== 'backup_create') reauth(ctx)
  try {
    if (action === 'backup_create') return snapshot('manual')
    if (action === 'backup_download') return { data: load(b.id).toString('base64') }
    if (action === 'backup_restore') {
      deny(b.confirm === true && !S.tasks.some((t) => t.status === 'running'))
      restore(b.data ? Buffer.from(b.data, 'base64') : load(b.id), origin)
      return { ok: true }
    }
    ok(false)
  } catch (e) {
    problem(action === 'backup_restore' ? 'restore' : 'backup')
    throw e
  }
}
const day = 86400000
async function checkRelease() {
  const repo = process.env.ATC_RELEASE_REPO
  if (!repo || !/^[a-z\d_.-]+\/[a-z\d_.-]+$/i.test(repo) || !S.settings.updates) return
  const r = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': 'ATC-release-check' },
  })
  ok(r.ok)
  const data: any = await r.json()
  if (!S.settings.updates) return
  const match = /^v?(\d+\.\d+\.\d+)$/.exec(data.tag_name)
  if (!match) return
  const cur = version.split('.').map(Number),
    num = match[1].split('.').map(Number)
  const i = num.findIndex((n, i) => cur[i] !== n)
  if (i >= 0 && num[i] > cur[i] && S.update?.version !== match[1]) {
    const parts = /ATC-Components: (device|coordinator|both)\b/i.exec(data.body || '')?.[1] || 'both'
    S.update = { version: match[1], parts }
    notice('update', 'Update available', 'settings', parts)
    activity('system', 'update_available')
  }
}
export function maintenance() {
  if (!S.owner) return
  const n = clock(),
    s = S.settings
  if (s.backup_daily && n - (S.last_backup || 0) >= day) {
    S.last_backup = n
    try {
      snapshot('automatic')
    } catch {
      problem('backup')
    }
  }
  if (s.delete_days) {
    const ids = S.tasks
      .filter(
        (t) =>
          ['verified_complete', 'cancelled'].includes(t.status) &&
          Date.parse(t.updated_at) < n - s.delete_days * day,
      )
      .map((t) => t.id)
    const eligible = ids.filter((k) => !S.tasks.some((t) => t.parent_task_id === k && !ids.includes(t.id)))
    if (eligible.length)
      try {
        removeTasks(eligible)
      } catch {
        activity('system', 'retention_skipped')
      }
  }
  if (s.updates && n - (S.last_check || 0) >= day) {
    S.last_check = n
    checkRelease()
      .catch(() => activity('system', 'release_check_failed'))
      .finally(save)
  }
  save()
}
