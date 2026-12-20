import { status as handoffStatus } from './handoff.ts'
import { workerAccess, workerOptions, bridgeAllowed } from './access.ts'
import { labels } from './labels.ts'
import { taskEvent } from './goals.ts'
import { readAtcGuide } from './operator-guide.ts'
import {approvedReload} from './profile-reload.ts'
import {deviceWaps} from './wap.ts'
import { capabilities } from './harness-options.ts'
import {
  S,
  nonce,
  id,
  hash,
  equal,
  clock,
  iso,
  label,
  limit,
  ok,
  deny,
  activity,
  notice,
  profile,
  version,
  verifyOTP,
} from './core.ts'
import { z } from 'zod'
export const sockets = new Map<string, any>()
export function authenticate(req: any) {
  const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
  const d = key && S.devices.find((d) => d.key === hash(key) && !d.revoked && d.approved)
  deny(d)
  limit('device' + d.id, 5000)
  return d
}
export function pairing(b: any) {
  if (b.action === 'pair_code') {
    const code = nonce()
    S.pair = { digest: hash(code), expires: clock() + 300000 }
    return { code }
  }
  const d = S.devices.find((d) => d.id === b.id)
  ok(d, 'not_found', 404)
  if (b.action === 'approve_device') {
    deny(!d.revoked && !d.approved && d.deadline > clock())
    d.approved = true
    activity('owner', 'device_approved', d.id)
    return { ok: true }
  }
  if (b.action === 'revoke_device') {
    d.revoked = true
    delete d.web_activation
    delete d.pending
    d.status = 'revoked'
    d.outbox = []
    for (const t of S.tasks)
      for (const r of t.runs)
        if (r.device_id === d.id && ['running', 'sent', 'interrupting'].includes(r.state)) {
          r.state = 'paused'
          r.ended_at ??= iso()
        }
    sockets.get(d.id)?.close(4001, b.interrupt ? 'interrupt' : 'pause')
    sockets.delete(d.id)
    for (const t of S.tasks)
      if (t.device_id === d.id && t.status === 'running') {
        t.status = 'paused'
        taskEvent(t, 'device_revoked', 'owner')
        t.reason = 'device revoked'
      }
    notice('device', 'Device revoked', d.id)
    return { ok: true }
  }
  ok(false)
}
function pendingDevice(input: any, assisted?: string) {
  const ticket = nonce()
  const d = {
    name: input.name, id: id('dev'), platform: input.platform, available: input.available,
    claim: hash(ticket), deadline: clock() + 300000, status: 'pending', created_at: iso(),
    active: {}, outbox: [], seen: [], ...(assisted ? { assisted } : {}),
  }
  S.devices.push(d)
  activity(assisted ? 'local' : 'anonymous', 'pair', d.id)
  notice('device', 'Device approval requested', d.id)
  return { id: d.id, ticket }
}
const pendingDetails = {
  name: label,
  platform: z.string().max(80),
  available: z.array(label).max(30),
}
export function requestLocalWorker(b: any) {
  deny(S.owner)
  limit('local_worker_requests', 6, 300000)
  const input = z.strictObject({ ...pendingDetails, harness: z.enum(['codex', 'claude']) }).parse(b)
  deny(input.available.includes(input.harness))
  ok(!S.devices.some((d) => d.assisted && !d.revoked && !d.approved && d.deadline > clock()), 'conflict', 409)
  return pendingDevice(input, input.harness)
}
export function approveWebProfile(b: any) {
  const d = S.devices.find((d) => d.id === b.id && d.approved && !d.revoked && d.status === 'online')
  const p = S.profiles.find((p) => p.id === b.profile_id && !p.deleted && !p.disabled)
  const v = p && profile(p)
  deny(d?.assisted && v && !d.active[p.id] && v.version === b.version &&
    p.kind === 'official_' + d.assisted && v.adapter === d.assisted && d.available.includes(d.assisted))
  d.web_activation = { id:p.id, version:v.version, expires:clock()+120000 }
  activity('owner', 'device_profile_web_approved', d.id, p.id + ' ' + v.version)
  return { ok:true }
}
export function device(ctx: any) {
  const { path, b, ip, req } = ctx
  if (path === '/device/pair') {
    limit('pair' + ip, 15, 300000, 900000)
    const input = z.strictObject({ ...pendingDetails, code: z.string() }).parse(b)
    deny(S.pair?.expires > clock() && equal(hash(input.code), S.pair.digest))
    delete S.pair
    return pendingDevice(input)
  }
  if (path === '/device/claim') {
    limit('claim' + ip, 150)
    const d = S.devices.find(
      (d) => d.id === b.id && d.claim === hash(String(b.ticket)) && d.deadline > clock() && !d.revoked,
    )
    deny(d)
    if (!d.approved) return { pending: true }
    const key = nonce()
    d.key = hash(key)
    delete d.claim
    d.status = 'offline'
    activity(d.id, 'paired')
    return { key }
  }
  const d = authenticate(req)
  if (path === '/device/tool-options') return workerOptions(d,b)
  if (path === '/device/tool-request') return workerAccess(d,b)
  if (path === '/device/guide') bridgeAllowed(d,b,'wiki')
  if (path === '/device/task-brief') {
    bridgeAllowed(d,b,'tasks')
    const { task_id, run_id } = z.strictObject({ task_id: z.string(), run_id: z.string() }).parse(b)
    const t = S.tasks.find(t => t.id === task_id)
    deny(t && t.device_id === d.id && (!t.handoff || handoffStatus(t) === 'accepted'))
    const run = t.runs.find(r => r.id === run_id)
    deny(run && run.device_id === d.id && !run.ended_at &&
      ['sent', 'running'].includes(run.state) && run.handoff_revision === t.handoff?.revision)
    return { display_only: true, ...labels(t) }
  }
  activity(d.id, path)
  if (path === '/device/health') return { version }
  if (path === '/device/guide') return readAtcGuide(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional().parse(b.topic))
  if (path === '/device/profiles/fetch') {
    d.last_fetch = iso()
    return {
      web_approval: d.web_activation?.expires > clock()
        ? { id:d.web_activation.id, version:d.web_activation.version } : null,
      profiles: S.profiles
        .filter((p) => !p.deleted)
        .map((p) => {
          const v = profile(p)
          return { name: v.name, version: v.version, id: p.id }
        }),
    }
  }
  const p = S.profiles.find((p) => p.id === b.id && !p.deleted)
  if (path === '/device/profiles/remove') {
    deny(!p && Object.hasOwn(d.active, b.id))
    delete d.active[b.id]
    return { ok: true }
  }
  ok(p && !p.disabled && b.version === profile(p).version, 'unavailable', 409)
  if (path === '/device/profiles/activate') {
    ok(!d.profile_reload, 'conflict', 409)
    deny(b.confirm === true)
    if (!d.active[p.id] || d.wap_state?.[p.id]==='revoked') {
      limit('activation' + d.id, 6, 300000, 600000)
      if (b.web === true) {
        const a = d.web_activation
        deny(a?.id === p.id && a.version === b.version && a.expires > clock())
        delete d.web_activation
      } else {
        deny(!d.assisted || profile(p).adapter !== d.assisted)
        deny(verifyOTP(b.otp))
      }
    }
    d.pending = { id: p.id, version: b.version, expires: clock() + 60000 }
    const {default_editors, ...deviceProfile} = profile(p)
    return deviceProfile
  }
  if (path === '/device/profiles/confirm') {
    deny(d.pending?.id === p.id && d.pending.version === b.version && d.pending.expires > clock())
    delete d.pending
    d.active[p.id] = b.version
    if(d.wap_state?.[p.id]==='revoked')delete d.wap_state[p.id]
    if (d.loaded) delete d.loaded[p.id]
    activity(d.id, 'device_profile_activated', p.id, b.version)
    if (!d.default_profile) d.default_profile = p.id
    if (d.id === S.settings.default_device && !S.settings.default_profile) S.settings.default_profile = p.id
    return { ok: true }
  }
  ok(false, 'not_found', 404)
}
export const deviceProfileStatuses=deviceWaps
export function views(owner = false) {
  return {
    devices: S.devices.map(({ key, claim, seen, agent_preferences, outbox, pending, web_activation, ...d }) => ({
      ...d,
      is_default: S.settings.default_device === d.id,
    })),
    profiles: S.profiles
      .filter((p) => !p.deleted)
      .map((p) => {
        const v = profile(p)
        return {
          id: p.id,
          name: v.name,
          version: v.version,
          kind: p.kind,
          experimental: p.kind === 'custom',
          disabled: p.disabled,
          models: v.models,
          profile_options: owner ? capabilities({...v, launch_defaults:undefined}, {
            codex_cli_options:true, codex_service_tier:true, claude_stream:true,
          }) : undefined,
          task_defaults: v.task_defaults || {},
          launch_defaults: v.launch_defaults || {},
          model_policy: v.model_policy || 'default',
          strict_verification: v.strict_verification === true,
          reload_eligible: owner && !p.disabled && approvedReload(p.versions.at(-2),p.versions.at(-1),p.kind),
          reload_approved: owner && p.auto_reload_approval?.version === v.version,

          capabilities: {
            plan_mode: v.plan_mode,
            model_selection: v.models.length > 0,
            resume: !!v.resume.length,
            bridge_tools: v.bridge,
          },
          devices: S.devices.map((d) => ({
            device_id: d.id,
            capabilities:capabilities(v,d.harness_capabilities,{
              ...d.harness_defaults?.[p.id], ...(d.models?.[p.id] ? {model:d.models[p.id]} : {}),
            }),
            version: d.active[p.id],
            state: d.revoked?'revoked':d.wap_state?.[p.id] || (p.disabled?'disabled':!d.active[p.id]
              ? 'pending_activation'
              : d.active[p.id] === v.version
                ? 'active'
                : 'pending_reload'),
          })),
        }
      }),
  }
}
