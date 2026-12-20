import { modelName, ok } from './validation.ts'
export { modelName, ok }
import { capabilities, effectiveOptions, launchOptions } from './harness-options.ts'
import { DatabaseSync } from 'node:sqlite'
import {
  randomBytes,
  createHash,
  createHmac,
  scryptSync,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'
export type Dict = Record<string, any>
export const dataVersion = '1.0.0'
export const version = '1.2.0',
  clock = () => Date.now(),
  iso = () => new Date().toISOString()
export const nonce = () => randomBytes(32).toString('base64url'),
  id = (prefix: string) => prefix + '_' + randomBytes(16).toString('hex')
export const hash = (s: string) => createHash('sha256').update(s).digest('base64url')
export function equal(a: any, b: any) {
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))
  )
}
export const deny = (value: any) => ok(value, 'forbidden', 403)
export const root = process.env.ATC_DATA || '/data',
  backupDir = process.env.ATC_BACKUPS || '/backups'
process.umask(0o077)
for (const dir of [root, backupDir]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
const keyfile = root + '/key'
if (!fs.existsSync(keyfile)) {
  ok(!fs.existsSync(root + '/atc.db'), 'missing_key')
  fs.writeFileSync(keyfile, randomBytes(32), { flag: 'wx' })
}
let key: Buffer = fs.readFileSync(keyfile)
export function seal(secret: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, c.update(secret), c.final(), c.getAuthTag()]).toString('base64')
}
export function reveal(enc: string) {
  const b = Buffer.from(enc, 'base64'),
    d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAuthTag(b.subarray(-16))
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString()
}
export function password(p: string, salt = nonce()) {
  return (
    salt + '.' + scryptSync(p, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }).toString('hex')
  )
}
export function totp(secret: string, step = Math.floor(clock() / 30000)) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', Buffer.from(secret, 'base64')).update(b).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
}
export function base32(secret: string) {
  const bits = Array.from(Buffer.from(secret, 'base64'), (x) => x.toString(2).padStart(8, '0')).join('')
  return bits
    .match(/.{5}/g)!
    .map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(x, 2)])
    .join('')
}
export function verifyOTP(code: any, who = S.owner) {
  const step = Math.floor(clock() / 30000)
  for (const n of [step, step - 1, step + 1])
    if (n > (who.lastStep || 0) && equal(code, totp(reveal(who.secret), n))) {
      who.lastStep = n
      return true
    }
  return false
}
export const db = new DatabaseSync(root + '/atc.db')
db.exec(
  'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)',
)
const row = db.prepare('SELECT body FROM state WHERE id=1').get()
export const settings = z.strictObject({
  mode: z.enum(['harness_default', 'plan_first']),
  ask: z.boolean(),
  default_device: z.string(),
  default_profile: z.string(),
  default_coordinator: z.string().regex(/^(?:crd_[0-9a-f]{32})?$/).optional(),
  concurrency: z.number().int().min(0).max(10000),
  limits: z.record(
    z.string().regex(/^dev_[0-9a-f]{32}:prf_[0-9a-f]{32}$/),
    z.number().int().min(0).max(10000),
  ),
  stall_minutes: z.number().int().min(1),
  delivery_minutes: z.number().int().min(1),
  ignore_limits: z.boolean(),
  retry_once: z.boolean(),
  include_logs: z.boolean(),
  backup_daily: z.boolean(),
  retention: z.number().int().min(1),
  delete_days: z.number().int().min(0),
  updates: z.boolean(),
  timezone: z
    .string()
    .max(80)
    .refine((x) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: x })
        return true
      } catch {
        return false
      }
    }),
})
export const S: Dict = row
  ? JSON.parse(String(row.body))
  : {
      version: dataVersion,
      owner: null,
      devices: [],
      profiles: [],
      tasks: [],
      clients: [],
      grants: [],
      tickets: [],
      access: [],
      refresh: [],
      sessions: [],
      notifications: [],
      activity: [],
      backups: [],
      rates: {},
      settings: {
        mode: 'harness_default',
        ask: false,
        default_device: '',
        default_profile: '',
        concurrency: 2,
        limits: {},
        stall_minutes: 30,
        delivery_minutes: 60,
        ignore_limits: false,
        retry_once: false,
        include_logs: false,
        backup_daily: false,
        retention: 5,
        delete_days: 0,
        updates: true,
        timezone: 'UTC',
      },
    }
ok(S.version === dataVersion, 'incompatible_data')
S.goals ??= []
S.dictionary ??= {entries:[],reviews:[]}
export const save = () => db.prepare('INSERT OR REPLACE INTO state VALUES(1,?)').run(JSON.stringify(S))
export function exportKey() {
  return Buffer.from(key)
}
export function replaceState(data: Dict, k: Buffer) {
  const previous = key
  key = k
  try {
    reveal(data.owner.secret)
  } catch {
    key = previous
    ok(false, 'invalid_backup')
  }
  key = previous
  data.owner.secret = seal(
    (() => {
      key = k
      try {
        return reveal(data.owner.secret)
      } finally {
        key = previous
      }
    })(),
  )
  for (const name of Object.keys(S)) delete S[name]
  Object.assign(S, { goals: [], dictionary:{entries:[],reviews:[]} }, data, { sessions: [], tickets: [], pair: null })
  save()
}
export function activity(actor: string, action: string, target = '', summary = '') {
  S.activity.unshift({ id: id('act'), actor, action, target, summary, created_at: iso() })
}
export function notice(category: string, title: string, link: string, body = '', run_id?: string) {
  S.notifications.unshift({ id: id('ntf'), category, title, link, body, ...(run_id ? { run_id } : {}), created_at: iso(), reads: {} })
}
export function limit(bucket: string, max: number, window = 60000, lock = window) {
  const n = clock(),
    key = hash(bucket),
    r = (S.rates[key] ??= { hits: [], until: 0 })
  if (r.until > n) ok(false, 'rate_limited', 429)
  r.hits = r.hits.filter((t: number) => t > n - window)
  if (r.hits.length >= max) {
    r.until = n + lock
    activity('system', 'rate_blocked')
    ok(false, 'rate_limited', 429)
  }
  r.hits.push(n)
}
export function prune() {
  for (const k of ['tickets', 'sessions', 'access', 'refresh']) S[k] = S[k].filter((x) => x.expires > clock())
  for (const k of Object.keys(S.rates))
    if (S.rates[k].until < clock() && S.rates[k].hits.at(-1) < clock() - 86400000) delete S.rates[k]
  S.clients = S.clients.filter(
    (c) => c.kind === 'manual' || c.revoked_at || c.expires > clock() || S.grants.some((g) => g.client_id === c.client_id && !g.revoked),
  )
}
export const find = (list: any[], key: string) => {
  const x = list.find((v) => v.id === key)
  ok(x, 'not_found', 404)
  return x
}
export const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N} _.-]+$/u)
const arg = z
  .string()
  .max(4096)
  .refine((x) => !x.includes('\0'))
export const profileSchema = z.strictObject({
  name: label,
  executable: arg.min(1),
  args: z.array(arg).max(128),
  resume: z.array(arg).max(128),
  env: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(100),
  interrupt: z.enum(['SIGINT', 'SIGTERM']),
  strict_verification: z.boolean().optional(),
  default_editors: z.array(z.string().regex(/^[a-z]{1,6}_[0-9a-f]{32}$/)).max(50).optional(),
  trusted_agents: z.record(z.string().min(1).max(512).refine(x=>x==='.' || x.split('/').every(y=>y && y!=='.' && y!=='..' && !y.includes('\0'))),
    z.string().regex(/^[0-9a-f]{64}$/)).refine(x=>Object.keys(x).length<=32).optional(),
  model_policy: z.enum(['default','skip','enforce']).optional(),
  launch_defaults: launchOptions.optional(),
  task_defaults: z.strictObject({
    mode: z.enum(['plan_first','harness_default']).optional(),
    priority: z.number().int().min(-100000).max(100000).optional(),
    working_dir: z.string().trim().min(1).max(4096).refine(x=>!x.startsWith('/') && !x.split('/').includes('..') && !x.includes('\0')).optional(),
    create_working_dir: z.boolean().optional(),
  }).optional(),
  models: z.array(modelName).max(200),
  plan_mode: z.enum(['native', 'emulated', 'none']),
  adapter: z.enum(['claude', 'codex', 'custom']),
  bridge: z.boolean(),
  limit_patterns: z.array(z.string().min(1).max(128)).max(24),
  option_choices: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,24}$/), z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,24}$/),z.array(arg).max(16))).optional(),
})
export function profile(p: any) {
  return { ...p.versions.at(-1), id: p.id, kind: p.kind, disabled: p.disabled }
}
export function editProfile(data: any, p?: any, kind = 'custom') {
  const v = profileSchema.parse(data)
  if (v.option_choices && Object.keys(v.option_choices).length)
    ok((p?.kind ?? kind) === 'custom' && v.adapter === 'custom' && v.args.filter(a=>a==='{options}').length === 1 &&
      (!v.resume.length || v.resume.filter(a=>a==='{options}').length === 1), 'invalid_custom_options')
  const candidate = { ...v, kind: p?.kind ?? kind }
  const defaults = v.launch_defaults || {}
  if (v.model_policy === 'enforce') ok(defaults.model, 'validation', 400, 'Enforcement requires a model ID.')
  if (defaults.model) ok(v.args.includes('{model}') && (!v.resume.length || v.resume.includes('{model}')),
    'validation',400,'Include {model} in launch and resume arguments.')
  ok(v.task_defaults?.mode !== 'plan_first' || v.plan_mode !== 'none')
  effectiveOptions(candidate, capabilities(candidate, {codex_cli_options:true,codex_service_tier:true,claude_stream:true}), defaults)
  if (!p) {
    p = { id: id('prf'), kind, versions: [], disabled: false, created_at: iso() }
    S.profiles.push(p)
  }
  p.versions.push({ ...v, version: id('v'), created_at: iso() })
  if (p.versions.length > 1) notice('profile', 'Manual reload needed', p.id)
  return p
}
export function officialDefinition(name:string) {
    const c = name === 'claude'
    const common = c
      ? [
          '-p',
          '--output-format',
          'stream-json',
          '--verbose',
          '{bridge}',
          '{model}',
          '{plan}',
          '--',
          '{prompt}',
        ]
      : ['--json', '--skip-git-repo-check', '{bridge}', '{model}', '--', '{prompt}']
    return {
        name: c ? 'Claude Code' : 'Codex',
        executable: name,
        args: c ? common : ['exec', ...common],
        resume: c
          ? ['--resume', '{session_id}', ...common]
          : ['exec', 'resume', ...common.slice(0, -1), '{session_id}', '{prompt}'],
        env: c ? ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL'] : [],
        interrupt: 'SIGINT',
        models: [],
        plan_mode: c ? 'native' : 'emulated',
        adapter: name,
        bridge: true,
        limit_patterns: [
          'usage limit',
          'usage_limit',
          'rate_limit_error',
          'insufficient_quota',
          'out of credits',
        ],
      }
}
export function official() {
  for (const name of ['claude','codex']) editProfile(officialDefinition(name),undefined,'official_'+name)
}
export function issueSetup() {
  deny(!S.owner)
  const code = nonce()
  S.setup = { digest: hash(code), expires: clock() + 900000 }
  save()
  return code
}
