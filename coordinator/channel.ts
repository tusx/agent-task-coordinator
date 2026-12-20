import { deliverable } from './handoff.ts'
import {nextWap,presetFor,presets} from './wap.ts'
import { eligibleReload } from './profile-reload.ts'
import { clearHarnessSnapshots, recordHarnessSnapshot } from './run-observation.ts'
import { WebSocketServer } from 'ws'
import { S, limit, deny, ok, clock, iso, activity, notice, id, version, save } from './core.ts'
import { authenticate, sockets } from './devices.ts'
const service = new WebSocketServer({ noServer: true, maxPayload: 1000000, perMessageDeflate: false })
const connections = new Map<string, any>()
// Live terminal requests never enter the durable dispatch outbox. One pending
// map per socket prevents late replies crossing a device reconnection.
function terminalLink(write: (message: any) => void) {
  const pending = new Map<string, any>()
  function request(task_id: string, run_id: string, type: string, payload: any) {
    if (pending.size >= 32) return { outcome: 'busy' }
    const key = id('msg')
    return new Promise<any>((resolve) => {
      function finish(reply: any) {
        clearTimeout(timer)
        pending.delete(key)
        resolve(reply)
      }
      const timer = setTimeout(() => finish({ outcome: 'delivery_unknown' }), 5000)
      pending.set(key, { task_id, run_id, finish })
      try {
        write({ id: key, task_id, run_id, type, payload })
      } catch {
        finish({ outcome: 'delivery_unknown' })
      }
    })
  }
  function result(m: any) {
    const row = pending.get(m.payload.request_id)
    if (row && row.task_id === m.task_id && row.run_id === m.run_id) row.finish(m.payload)
  }
  function close() {
    for (const row of pending.values()) row.finish({ outcome: 'delivery_unknown' })
  }
  return { request, result, close }
}
export function liveRequest(d: any, task: string, run: string, type: string, payload: any) {
  const link = connections.get(d.id)
  if (!link?.ready() || d.revoked || !d.compatible || d.status !== 'online') return { outcome: 'offline' }
  if (!d.harness_capabilities?.terminal) return { outcome: 'unsupported' }
  return link.request(task, run, type, payload)
}
export function dispatch(d: any, type: string, t: any, r: any, payload: any) {
  const m = { id: id('msg'), type, task_id: t?.id || '', run_id: r?.id || '', payload, created: clock() }
  d.outbox.push(m)
  activity('system', type, r?.id || d.id)
  save()
  connections.get(d.id)?.flush()
}
export function channels(server: any, receive: Function, schedule: Function) {
  for (const d of S.devices) if (d.status === 'online') d.status = 'offline'
  server.on('upgrade', (req, socket, head) => {
    try {
      limit('upgrade' + req.socket.remoteAddress, 80)
      deny(req.url === '/device/ws' && !req.headers.origin)
      const d = authenticate(req)
      service.handleUpgrade(req, socket, head, (ws) => {
        const old = sockets.get(d.id)
        old?.close(4000, 'replaced')
        sockets.set(d.id, ws)
        let seq = 0,
          last = 0,
          heard = clock(),
          ready = false
        const observationConnection = id('obs')
        const sent = new Map<string, number>()
        function write(m: any) {
          if (ws.readyState !== 1) return
          if (ws.bufferedAmount > 5000000) {
            ws.terminate()
            return
          }
          ws.send(JSON.stringify({ ...m, seq: ++seq }))
        }
        const control = (type: string, payload = {}) => write({ type, id: id('msg'), payload })
        function flush() {
          if (!ready || !d.compatible || d.revoked || sockets.get(d.id) !== ws) return
          for (const m of d.outbox)
            if (!sent.has(m.id) && deliverable(m)) {
              write(m)
              sent.set(m.id, seq)
            }
        }
        const link = terminalLink(write)
        connections.set(d.id, {
          flush,
          request: link.request,
          ready: () => ready && sockets.get(d.id) === ws && ws.readyState === 1,
        })
        const timer = setInterval(() => {
          if (clock() - heard > 90000) ws.terminate()
          else control('ping')
        }, 30000)
        ws.on('message', (raw) => {
          try {
            deny(!d.revoked && sockets.get(d.id) === ws)
            const m = JSON.parse(raw.toString()),
              p = m.payload
            ok(
              m.seq === last + 1 &&
                typeof m.id === 'string' &&
                m.id.length < 100 &&
                p &&
                typeof p === 'object',
            )
            last = m.seq
            heard = clock()
            d.last_seen = new Date(heard).toISOString()
            if (m.type === 'ack') {
              ok(Number.isInteger(p.upto_seq) && p.upto_seq <= seq)
              d.outbox = d.outbox.filter((x) => {
                const n = sent.get(x.id)
                if (n && n <= p.upto_seq) {
                  sent.delete(x.id)
                  return false
                }
                return true
              })
            } else if (m.type === 'hello') {
              ok(
                typeof p.version === 'string' &&
                  p.version.length < 48 &&
                  p.active &&
                  Array.isArray(p.available),
              )
              d.version = p.version
              d.compatible = p.version === version
              d.status = 'online'
              d.loaded = p.active
              d.agent_preferences = p.agent_preferences || {}
              if (d.compatible) recordHarnessSnapshot(d.id, observationConnection, last, heard, p.harness_runs)
              else clearHarnessSnapshots(d.id, observationConnection)
              d.harness_capabilities = {
                wap: p.harness_capabilities?.wap === true,
                tool_access: p.harness_capabilities?.tool_access === true,
                idle_profile_reload: p.harness_capabilities?.idle_profile_reload === true,
                codex_service_tier: p.harness_capabilities?.codex_service_tier === true,
                codex_cli_options: p.harness_capabilities?.codex_cli_options === true,
                claude_stream: p.harness_capabilities?.claude_stream === true,
                terminal: p.harness_capabilities?.terminal === true,
                home_relative_mkdir: p.harness_capabilities?.home_relative_mkdir === true,
              }
              d.available = p.available.filter(x=>typeof x==='string' && Object.hasOwn(presets,x))
              d.harness_auth=Object.fromEntries(d.available.map(x=>[x,['signed_in','sign_in_required'].includes(p.harness_auth?.[x])?p.harness_auth[x]:'unknown']))
              if (!ready) {
                ready = true
                activity(d.id, 'online')
                if (!S.settings.default_device) {
                  S.settings.default_device = d.id
                  S.settings.default_profile = d.default_profile || ''
                }
                if (!d.compatible) notice('device', 'Device version incompatible', d.id)
              }
              const hold = d.profile_reload
              if (hold && (p.active[hold.profile_id] === hold.to || hold.connection !== observationConnection)) {
                if (p.active[hold.profile_id] === hold.to) {
                  d.active[hold.profile_id] = hold.to
                  if(hold.preset){
                    if(d.wap_state)delete d.wap_state[hold.profile_id]
                    delete d.wap_failed
                  }
                  activity(d.id,hold.preset?'device_wap_activated':'device_profile_idle_reloaded',hold.profile_id,hold.to)
                } else activity(d.id,'device_profile_idle_reload_not_loaded',hold.profile_id,hold.to)
                delete d.profile_reload
              }
              if (!d.profile_reload && p.harness_capabilities?.idle_profile_reload === true &&
                  Array.isArray(p.harness_runs) && p.harness_runs.length === 0) {
                const install=nextWap(d,heard)
                const target = install || S.profiles.find(x=>!d.wap_state?.[x.id] && eligibleReload(d,x,x.auto_reload_approval,S.tasks,heard))
                if (target) {
                  const current = target.versions.at(-1)
                  const {default_editors,...offer} = current
                  const hold = { id:id('rel'),preset:install?presetFor(install):'',profile_id:target.id,from:d.active[target.id],to:current.version,connection:observationConnection }
                  d.profile_reload = hold
                  save()
                  if(install)control('wap_install',{id:hold.id,profile_id:hold.profile_id,to:hold.to,preset:hold.preset,name:current.name})
                  else control('idle_profile_reload',{id:hold.id,profile_id:hold.profile_id,from:hold.from,to:hold.to,profile:{...offer,id:target.id}})
                }
              }
              flush()
              schedule()
            } else if (m.type === 'idle_profile_reload_rejected') {
              const hold=d.profile_reload
              ok(hold?.id === p.id && hold.connection === observationConnection)
              delete d.profile_reload
              if(hold.preset)d.wap_failed=hold.profile_id
              activity(d.id,'device_profile_idle_reload_refused',hold.profile_id,hold.to)
              schedule()
            } else if (m.type === 'terminal_result') {
              deny(ready && d.compatible)
              link.result(m)
            } else if (m.type !== 'pong') {
              deny(ready && d.compatible)
              if (!d.seen.includes(m.id)) {
                receive(d, m)
                d.seen.push(m.id)
                if (d.seen.length > 10000) d.seen.shift()
              }
            }
            save()
            if (m.type !== 'ack' && m.type !== 'pong') control('ack', { upto_seq: last })
          } catch {
            activity(d.id, 'refused_message')
            save()
            ws.close(1008)
          }
        })
        ws.on('error', () => ws.terminate())
        ws.on('close', () => {
          clearInterval(timer)
          link.close()
          if (sockets.get(d.id) !== ws) return
          sockets.delete(d.id)
          connections.delete(d.id)
          if (!d.revoked) {
            d.status = 'offline'
            clearHarnessSnapshots(d.id, observationConnection)
            activity(d.id, 'offline')
            notice('device', 'Device offline', d.id)
            receive(d, { type: 'offline' })
          }
          save()
        })
      })
    } catch {
      activity('anonymous', 'upgrade_refused')
      save()
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    }
  })
}
