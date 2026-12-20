import {instructionAction,instructionView} from './instructions.ts'
import {wapAction, createWap, presets} from './wap.ts'
import { runIntegration } from './integrations.ts'
import { activeParents } from './timeline.ts'
import { migrateTaskGoals } from './goals.ts'
import { ownerWiki } from './operator-guide.ts'
import { approvedReload } from './profile-reload.ts'
import { capabilities, effectiveOptions, requestedOptions } from './harness-options.ts'
import { backup, maintenance } from './upkeep.ts'
import { mcp, receive, tick, schedule, tool, ownerFeed, removeTasks, creatorNames, taskCoordinators, taskView, ownerNotifications } from './tasks.ts'
import { channels } from './channel.ts'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import { z } from 'zod'
import {
  S,
  version,
  save,
  ok,
  deny,
  hash,
  activity,
  notice,
  limit,
  prune,
  issueSetup,
  settings,
  editProfile,
  profile,
  find,
  clock,
  iso,
  root,
} from './core.ts'
import { auth, reauth, reauthPasswordTOTP, session, safeOrigin } from './auth.ts'
import { oauth, revoke, bearer, coordinatorClients, createCoordinatorClient, revokeCoordinatorClient, renameCoordinator, consentTicket } from './oauth.ts'
import { device, pairing, views, deviceProfileStatuses, sockets, requestLocalWorker, approveWebProfile } from './devices.ts'
import { active as activeCoordinator } from './routing.ts'
import { migrateTools, toolsView, ownerToolsAction } from './access.ts'
migrateTaskGoals()
migrateTools()
save()
const port = Number(process.env.PORT || 8787)
const assets = new Map<string, [string, string]>([
  ['/', ['public/index.html', 'text/html']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
])
function unique(params: URLSearchParams) {
  const o = Object.create(null)
  for (const [k, v] of params) {
    ok(!Object.hasOwn(o, k))
    o[k] = v
  }
  return o
}
function origin(req: any) {
  const host = req.headers.host
  ok(host && /^[a-zA-Z0-9.\[\]:-]+$/.test(host))
  const origin = new URL((req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http') + '://' + host)
    .origin
  deny(!S.owner || origin === S.owner.origin)
  return origin
}
function isFeed(action: string, b: any) {
  return action === 'tool' && b.feed === true && ['search_tasks','search_activity'].includes(b.name)
}
async function owner(ctx: any) {
  const { action: a, b } = ctx
  const login = await auth(ctx)
  if (login !== null) return login
  const s = ctx.session
  deny(s)
  if (['backup_create', 'backup_download', 'backup_restore'].includes(a)) return backup(ctx)
  if(a==='tool_inbox') return {requests:toolsView().requests}
  if (a === 'tools_check') {
    limit('browser-check',8)
    return runIntegration('browser','example',{})
  }
  if (a === 'tools_manage') {
    if (b.op==='list') return ownerToolsAction(b)
    reauth(ctx)
    return ownerToolsAction(b)
  }
  if (a === 'clear') {
    for (const n of S.notifications) if (n.reads.owner) n.cleared = true
    return { ok: true }
  }
  if (isFeed(a, b)) return ownerFeed(b.name, b.args)
  if (a === 'tool') {
    // Most tools already record a specific event synchronously. Do not add
    // a second generic event, or log background badge and timeline reads.
    if (b.name==='set_default_instructions'||b.name==='disable_profile') reauth(ctx)
    const before = S.activity[0]
    const result = tool('owner', true, b.name, b.args)
    const polling = (b.name === 'list_blockers' && b.args?.limit === 1) ||
      (b.name === 'get_task' && b.args?.timeline_only === true)
    if (!polling && S.activity[0] === before) activity('owner', b.name, b.args?.task_id || '')
    return result
  }
  if (a === 'delete_tasks') {
    reauth(ctx)
    removeTasks(z.array(z.string()).min(1).parse(b.ids))
    return { ok: true }
  }
  if (a === 'atc_wiki') return ownerWiki
  if (a === 'device_profile_status') return {devices:deviceProfileStatuses()}
  if (a === 'state') {
    const creators = creatorNames(), activeIds = activeParents('owner')
    return {
      version,
      ...views(true),
      device_profile_statuses: deviceProfileStatuses(),
      wap_presets:presets,
      default_instructions:instructionView(),
      wiki: ownerWiki,
      tools: toolsView(),
      settings: S.settings,
      task_coordinator_choices: taskCoordinators().map(g => ({id:g.id,name:creators.get(g.id)})),
      instruction_editors: S.grants.filter(activeCoordinator).map(g=>({id:g.id,name:creators.get(g.id)})),
      activity: S.activity.slice(0, 250),
      tasks: S.tasks.map(t => taskView(t, creators, 'owner', false, t, activeIds)),
      notifications: ownerNotifications(),
      coordinators: S.grants.map(({ id, name, scope, created_at, last_seen, revoked, expires }) => ({
        id,
        name: creators.get(id) || name,
        scope,
        created_at,
        last_seen,
        revoked,
        expires,
      })),
      backups: S.backups,
      update: S.update,
      clients: coordinatorClients(ctx.origin),
      consent: consentTicket(b.ref, ctx.origin),
    }
  }
  if (a === 'approve_device' && S.devices.some((d) => d.id === b.id && d.assisted)) reauthPasswordTOTP(ctx)
  if (a === 'approve_profile_web') {
    reauthPasswordTOTP(ctx)
    return approveWebProfile(b)
  }
  if (['pair_code', 'approve_device', 'revoke_device'].includes(a)) return pairing(b)
  if (a === 'coordinator_rename') {
    reauth(ctx)
    return renameCoordinator(ctx)
  }
  if (a === 'coordinator_client_create' || a === 'coordinator_client_revoke') {
    reauth(ctx)
    return a === 'coordinator_client_create' ? createCoordinatorClient(ctx) : revokeCoordinatorClient(ctx)
  }
  if (a === 'revoke') {
    reauth(ctx)
    revoke(find(S.grants, b.id))
    return { ok: true }
  }
  if (a==='instruction_save') {
    reauth(ctx)
    return instructionAction('owner','set_default_instructions',b)
  }
  if(a==='wap_create' || a==='wap_device'){
    reauth(ctx)
    return a==='wap_create'?createWap(b):wapAction(b)
  }
  if (a === 'profile_get') {
    reauth(ctx)
    return profile(find(S.profiles, b.id))
  }
  if (a === 'profile_save') {
    reauth(ctx)
    const p = b.id ? find(S.profiles, b.id) : null
    deny(!p?.deleted)
    const x = editProfile(b.profile, p)
    const now = profile(x)
    delete x.auto_reload_approval
    const older = x.versions.at(-2)
    const auto = b.reload_when_idle === true && approvedReload(older, x.versions.at(-1), x.kind)
    if (auto) {
      x.auto_reload_approval = { approved_by:'owner', profile_id:x.id, version:now.version }
      activity('owner','profile_idle_reload_approved',x.id,now.version)
    }
    return { id: x.id, version: now.version, reload_when_idle:auto }
  }
  if (a === 'profile_approve_idle_reload') {
    reauth(ctx)
    const p = find(S.profiles,b.id)
    const current=p.versions.at(-1), older=p.versions.at(-2)
    ok(!p.deleted && !p.disabled && current.version===b.version && approvedReload(older,current,p.kind),
      'conflict',409,'This version changes more than approved model settings; use manual activation.')
    p.auto_reload_approval={approved_by:'owner',profile_id:p.id,version:current.version}
    activity('owner','profile_idle_reload_approved',p.id,current.version)
    return {ok:true}
  }
  if (a === 'profile_delete' || a === 'profile_toggle') {
    const p = find(S.profiles, b.id)
    if (a === 'profile_delete') {
      reauth(ctx)
      p.deleted = true
      p.disabled = true
    } else p.disabled = !p.disabled
    notice('profile', 'Profile status changed', p.id)
    return { ok: true }
  }
  if (a === 'harness_defaults') {
    reauthPasswordTOTP(ctx)
    const d = find(S.devices, b.id)
    const p = find(S.profiles, b.profile_id)
    const v = profile(p)
    deny(!d.wap_state?.[p.id] && d.approved && !d.revoked && !p.disabled && !p.deleted && d.active[p.id] === v.version)
    const chosen = requestedOptions(b.options || {})
    effectiveOptions(v, capabilities(v,d.harness_capabilities), chosen)
    d.harness_defaults ??= {}
    d.harness_defaults[p.id] = chosen
    activity('owner', 'harness_defaults_changed', d.id, p.id)
    return { ok:true }
  }
  if (a === 'device_defaults') {
    const d = find(S.devices, b.id)
    const p = profile(find(S.profiles, b.profile_id))
    deny(d.approved && !d.revoked && !d.wap_state?.[p.id] && d.active[p.id] === p.version && !p.disabled)
    ok(!b.model || p.models.includes(b.model))
    if (b.limit !== undefined)
      S.settings.limits[d.id + ':' + p.id] = z.number().int().min(0).max(10000).parse(b.limit)
    d.default_profile = p.id
    d.models ??= {}
    d.models[p.id] = b.model || ''
    if (S.settings.default_device === d.id) S.settings.default_profile = p.id
    return { ok: true }
  }
  if (a === 'settings') {
    const data = settings.parse(b.settings)
    if (data.default_device) {
      const d = find(S.devices, data.default_device)
      deny(d.approved && !d.revoked)
      if (data.default_profile)
        deny(!d.wap_state?.[data.default_profile] && d.active[data.default_profile] === profile(find(S.profiles, data.default_profile)).version)
    }
    if (data.default_coordinator) ok(taskCoordinators().some(g => g.id === data.default_coordinator),
      'coordinator_required', 409, 'Select an active write-enabled default coordinator.')
    S.settings = data
    return { ok: true }
  }
  if (a === 'diagnostics')
    return {
      version,
      platform: process.platform,
      devices: S.devices.map((d) => ({ status: d.status, version: d.version })),
      counts: { tasks: S.tasks.length, activity: S.activity.length },
    }
  ok(false, 'not_found', 404)
}
function send(res: any, v: any) {
  if (!res.writableEnded) {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(v))
  }
}
const server = http.createServer(
  { requestTimeout: 15000, headersTimeout: 10000, maxHeaderSize: 16384 },
  async (req, res) => {
    const ip = req.socket.remoteAddress || '?'
    let action = '',
      actor = 'anonymous',
      path = ''
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'strict-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self' https: http://localhost:* http://127.0.0.1:*",
    )
    try {
      const url = new URL(req.url!, 'http://localhost')
      path = url.pathname
      if (path === '/health') return send(res, { ok: true, version })
      limit('source' + ip, 6000)
      const o = path.startsWith('/device/') ? '' : origin(req)
      if (assets.has(path) && req.method === 'GET') {
        const [f, type] = assets.get(path)!
        res.setHeader('Content-Type', type + '; charset=utf-8')
        res.end(fs.readFileSync(new URL(f, import.meta.url)))
        return
      }
      const s = session(req)
      if (!s && !req.headers.authorization) limit('guest' + ip, 300)
      let b: any = unique(url.searchParams)
      if (req.method === 'POST') {
        const type = req.headers['content-type']?.split(';')[0]
        const form = ['/token', '/revoke', '/consent'].includes(path)
        if (['/api', '/consent'].includes(path)) deny(req.headers.origin === o)
        ok(
          type === (form ? 'application/x-www-form-urlencoded' : 'application/json') ||
            (path === '/mcp' && !req.headers.authorization),
        )
        let length = 0
        const chunks: Buffer[] = []
        for await (const data of req) {
          length += data.length
          ok(length <= (path === '/api' && s ? 135000000 : 1024 * 1024))
          chunks.push(data)
        }
        const raw = Buffer.concat(chunks).toString()
        b = form ? unique(new URLSearchParams(raw)) : JSON.parse(raw || '{}')
        ok(b && typeof b === 'object' && !Array.isArray(b))
      } else ok(req.method === 'GET')
      action = typeof b.action === 'string' ? b.action : ''
      const ctx = { b, action, origin: o, req, res, session: session(req), ip, path }
      let output: any
      if (path === '/api') {
        ok(req.method === 'POST')
        actor = s ? 'owner' : 'anonymous'
        output = await owner(ctx)
        if (!['tool_inbox','tools_manage','tools_check','tool', 'state', 'status', 'device_profile_status', 'atc_wiki', 'password_login', 'coordinator_rename', 'coordinator_client_create', 'coordinator_client_revoke'].includes(action))
          activity(actor, action)
      } else {
        deny(S.owner)
        if (path.startsWith('/device/')) {
          ok(req.method === 'POST')
          output = await device(ctx)
        } else if (path === '/mcp') {
          const g = bearer(ctx)
          actor = g.id
          output = await mcp(ctx, g)
        } else output = oauth(ctx)
      }
      if (path !== '/api' || (!isFeed(action, b) && action!=='tool_inbox')) save()
      send(res, output)
    } catch (e: any) {
      const code = e?.public ? e.code : 'validation'
      if (!res.writableEnded) {
        res.statusCode = e?.public ? e.status : 400
        if (path === '/mcp' || path.startsWith('/device/')) {
          try {
            limit('failures' + ip, 140)
          } catch {
            res.statusCode = 429
          }
        }
        if (['coordinator_rename','coordinator_client_create','coordinator_client_revoke','revoke'].includes(action) ||
            ['/register','/authorize','/consent','/token','/revoke'].includes(path))
          activity(actor, 'coordinator_oauth_refused', '', ['invalid_redirect_uri','invalid_scope','forbidden','rate_limited'].includes(code) ? code : 'Request refused')
        if (['approve_device','approve_profile_web'].includes(action)) activity(actor, 'device_approval_refused')
        if (code !== 'rate_limited')
          activity(
            actor,
            action === 'password_login' ? 'login_failed' : 'refused',
            '',
            code,
          )
        save()
        send(res, {
          error: code,
          code,
          message: e?.public && e.publicMessage ? e.publicMessage : 'Request refused',
          retryable: res.statusCode >= 500,
          timestamp: iso(),
        })
      }
    }
  },
)
channels(server, receive, schedule)
setInterval(tick, 10000).unref()
const sock = process.env.ATC_SETUP_SOCKET || '/tmp/atc-setup.sock'
if (fs.existsSync(sock) && fs.lstatSync(sock).isSocket()) fs.unlinkSync(sock)
net
  .createServer((c) => {
    c.on('error', () => {})
    c.end(S.owner ? 'Owner already enrolled\n' : 'Single-use owner code (15 minutes) ' + issueSetup() + '\n')
  })
  .listen(sock)
// Same-host operators can submit a pending claim from inside the coordinator container.
const workerSocket = sock + '.local-worker'
if (fs.existsSync(workerSocket) && fs.lstatSync(workerSocket).isSocket()) fs.unlinkSync(workerSocket)
net.createServer((c) => {
  let input = ''
  c.setTimeout(3000, () => c.destroy())
  c.on('error', () => {})
  c.on('data', (chunk) => {
    input += chunk.toString('utf8')
    if (input.length > 4096) return c.destroy()
    const at = input.indexOf('\n')
    if (at < 0 || !c.writable) return
    try {
      const result = requestLocalWorker(JSON.parse(input.slice(0, at)))
      save()
      c.end(JSON.stringify(result) + '\n')
    } catch {
      activity('local', 'device_pair_request_refused')
      save()
      c.end('{"error":"refused"}\n')
    }
  })
}).listen(workerSocket, () => fs.chmodSync(workerSocket, 0o600))
setInterval(() => {
  prune()
  maintenance()
  save()
}, 60000).unref()
server.listen(port, process.env.ATC_TEST_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0', () =>
  console.log('ATC ready', version),
)
// In the container Node is PID 1. Handle the service manager's stop explicitly.
process.once('SIGTERM', () => {
  save()
  server.close()
  process.exit(0)
})
