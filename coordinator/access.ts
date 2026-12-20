import {createWap,wapAction,presets} from './wap.ts'
import {label} from './core.ts'
import { z } from 'zod'
import { S, deny, ok, clock, iso, activity, id, profile, save, notice, limit } from './core.ts'
import { active, route } from './routing.ts'
import { readAtcGuide } from './operator-guide.ts'
import { visible, status as handoffStatus } from './handoff.ts'
import { runIntegration, integrationStatus, vaultAction } from './integrations.ts'

const registry = {
  tasks: 'Tasks', dictionary: 'Dictionary', goals: 'Task goals', skills: 'Skills', wiki: 'Wiki',
  questions: 'Questions', blockers: 'Blockers', activity: 'Activity', notifications: 'Notifications',
  devices: 'Devices', coordinators: 'Coordinators', profiles: 'Worker agent profiles', instructions:'Default Instructions', backups: 'Backups',
  settings: 'ATC settings', browser: 'Browser · CamoFox MCP', passwords: 'PMFA · Password Manager for Agents', telegram: 'Telegram bot',
}
const extra = new Set(['skills','backups','settings','browser','passwords','telegram'])
const keys = Object.keys(registry)
const key = z.string().refine(s => Object.hasOwn(registry,s))
const identifier=z.string().regex(/^[a-z]{1,6}_[a-f0-9]{32}$/)
const proposal=z.discriminatedUnion('mode',[
  z.strictObject({mode:z.literal('create'),name:label,preset:z.enum(Object.keys(presets) as [string,...string[]])}),
  z.strictObject({mode:z.enum(['install','cancel','enable','disabled','revoked']),id:identifier,profile_id:identifier,version:identifier}),
])
const reason = z.string().trim().max(300).optional()
const taskId = z.string().regex(/^(tsk|sub)_[a-f0-9]{32}$/)
const mode = z.enum(['default','ask','deny','allow'])
const request = {tool:key,task_id:taskId.optional(),reason}
export const accessSchemas = {
  list_tool_options:{task_id:taskId.optional()},
  propose_wap_change:{change:proposal,reason:z.string().trim().min(1).max(300)},
  list_tool_requests: {},
  relay_tool_request: {request_id:z.string().max(50),decision:z.enum(['relay','deny'])},
  request_tool: {...request,input:z.string().max(1500).optional()},
  propose_tool_change: {tool:key,mode,subject:z.string().max(90).optional(),reason:z.string().trim().min(1).max(300)},
}
export const accessOperation = (name:string) => Object.hasOwn(accessSchemas,name)
export function category(name:string) {
  if (name==='get_wap_options'||name==='propose_wap_change') return 'profiles'
  if (name.endsWith('_default_instructions')) return 'instructions'
  if (name.includes('dictionary') || name==='publish_definition') return 'dictionary'
  if (name.includes('goal')) return 'goals'
  if (name.includes('blocker')) return 'blockers'
  if (/question|discussion|private_decision/.test(name)) return 'questions'
  if (name.includes('notification')) return 'notifications'
  if (name.includes('profile')) return 'profiles'
  if (name==='read_atc_guide') return 'wiki'
  if (name==='list_devices') return 'devices'
  if (name==='list_coordinators') return 'coordinators'
  if (name==='search_activity') return 'activity'
  return 'tasks'
}
function actors() {
  return [
    ...S.grants.map(g=>({id:g.id,type:'coordinator',name:g.name || g.id,scope:g.scope,active:active(g)})),
    ...S.devices.flatMap(d=>['device','unit'].map(type=>({
      id:type==='device'?d.id:'unit:'+d.id,type,name:d.name+(type==='unit'?' · systemd connection':''),
      active:!!d.approved && !d.revoked,online:d.status==='online',bridge:!!d.harness_capabilities?.tool_access,
    }))),
    ...S.profiles.filter(p=>!p.deleted).map(p=>({id:p.id,type:'profile',name:profile(p).name,active:!p.disabled})),
  ]
}
export function migrateTools() {
  const p = S.toolAccess ??= { version:1, migrated_at:iso(), rules:{}, requests:[], grants:[], blocks:[] }
  ok(p.version===1)
  for (const a of actors()) {
    if (!Object.hasOwn(p.rules,a.id)) p.rules[a.id]={type:a.type, scope:a.scope, modes:{}}
  }
  return p
}
const policy = () => S.toolAccess || migrateTools()
function pruneRequests(p:any) {
  p.grants=p.grants.filter(g=>g.expires>clock())
  p.requests=p.requests.filter(r=>r.expires>clock() && !['revoked','applied'].includes(r.stage))
}
const canWrite = (id:string) => S.grants.some(g=>g.id===id && active(g))
function lead(t:any) {
  if (t.handoff) return handoffStatus(t)==='accepted'?t.handoff.to:null
  const root = t.parent_task_id ? S.tasks.find(x=>x.id===t.parent_task_id) : t
  const r = route(t)
  if (r) return r.lead
  return t.delegate_id || root?.lead_id || root?.created_by
}
function taskOpen(t:any) {
  return !!t && !['cancelled','verified_complete','complete_unverified'].includes(t.status)
}
function configured(subject:string,k:string) {
  return policy().rules[subject]?.modes?.[k] || 'default'
}
function match(a:any,b:any) {
  return a.actor===b.actor && a.tool===b.tool && a.device===b.device && a.profile===b.profile &&
    a.version===b.version && a.lead===b.lead
}
function verdict(c:any) {
  const p = policy()
  const subjects = c.device ? [c.device,'unit:'+c.device,c.profile] : [c.actor]
  const rules = subjects.map(s=>configured(s,c.tool))
  if (rules.includes('deny') || p.blocks.some(x=>x.task_id===c.task_id && x.tool===c.tool &&
      (!x.subject || subjects.includes(x.subject)))) return 'deny'
  const grants = p.grants.filter(g=>match(g,c) && g.expires>clock() && (!g.task_id || g.task_id===c.task_id))
  if (c.device) {
    // Every new task must pass its current coordinator, even with standing owner permission.
    const relayed = p.requests.some(r=>match(r,c) && r.task_id===c.task_id && r.stage==='approved' && r.expires>clock())
    if (!relayed) return 'relay'
  }
  if (grants.length || rules.every(v=>v==='allow')) return 'allow'
  if (c.device || extra.has(c.tool) || rules.includes('ask')) return 'ask'
  return 'allow'
}
export function nativeAllowed(actor:string,name:string,q?:any) {
  if (actor==='owner' || (accessOperation(name)&&name!=='propose_wap_change')) return true
  if ((name==='get_wap_options'||name==='propose_wap_change') && !nativeAllowed(actor,'list_devices',q)) return false
  const k=category(name)
  if (!q) return configured(actor,k)!=='deny'
  const task_id=q.task_id || q.parent_task_id ||
    (q.goal_id ? S.goals.find(g=>g.id===q.goal_id)?.links[0]?.task_id : undefined)
  return verdict({actor,tool:k,task_id})==='allow'
}
function liveRequest(r:any) {
  const t = S.tasks.find(t=>t.id===r.task_id)
  if (r.task_id && (!taskOpen(t) || !visible(t,r.lead || r.actor))) return false
  if (!r.device) return canWrite(r.actor) && (!t || lead(t)===r.actor)
  if (!t || lead(t)!==r.lead || (r.lead!=='owner' && !canWrite(r.lead))) return false
  return t.device_id===r.device && !S.devices.find(d=>d.id===r.device)?.wap_state?.[r.profile] && t.profile_id===r.profile &&
    S.devices.some(d=>d.id===r.device && d.approved && !d.revoked && d.active?.[r.profile]===r.version) &&
    S.profiles.some(v=>v.id===r.profile && !v.deleted && !v.disabled)
}
function enqueue(c:any,stage:string,why?:string) {
  const p=policy()
  pruneRequests(p)
  const prior=p.requests.find(r=>match(r,c) && r.task_id===c.task_id && r.change===c.change && r.subject===c.subject && JSON.stringify(r.wap)===JSON.stringify(c.wap) &&
    ['coordinator','owner','denied'].includes(r.stage) && r.expires>clock())
  if (prior) return {status:prior.stage,request_id:prior.id}
  limit('access:'+c.actor,30)
  const entry={...c,id:id('req'),stage,reason:why || '',created_at:iso(),expires:clock()+86400000}
  p.requests.unshift(entry)
  activity(c.actor,'tool_access_requested',c.task_id || '',c.tool)
  if(stage==='owner') {
    notice('tool_access','Tool approval requested · '+registry[c.tool], 'tools')
    S.notifications[0].recipients=['owner']
  } else {
    notice('tool_access','Worker requests '+registry[c.tool],c.task_id,'Review with list_tool_requests.')
    S.notifications[0].recipients=[c.lead,'owner']
  }
  save()
  return {status:stage,request_id:entry.id}
}
function grant(r:any,scope:string,minutes:number) {
  const p=policy()
  const expires=clock()+minutes*60000
  const {actor,device,profile,lead,version,tool}=r
  p.grants.unshift({actor,device,profile,lead,version,tool,id:id('perm'),task_id:scope==='task'?r.task_id:undefined,expires})
  r.expires=expires
  r.stage='approved'
}
function relay(r:any,choice:string) {
  deny(r.stage==='coordinator' && r.expires>clock() && liveRequest(r))
  if (choice==='deny') r.stage='denied'
  else {
    r.stage='approved'
    const p=policy()
    const standing=p.grants.find(g=>match(g,r) && (!g.task_id || g.task_id===r.task_id) && g.expires>clock())
    const ready=verdict(r)==='allow'
    if (ready && standing) r.expires=standing.expires
    if (!ready) {
      r.stage='owner'
      notice('tool_access','Tool approval requested · '+registry[r.tool],'tools')
      S.notifications[0].recipients=['owner']
    }
  }
  activity(r.lead,'tool_request_'+choice,r.task_id,r.tool)
  save()
  return {status:r.stage}
}
function setRules(subject:string,modes:Record<string,string>) {
  const p=migrateTools()
  const person=actors().find(a=>a.id===subject)
  deny(person)
  const changed=keys.filter(k=>modes[k] && configured(subject,k)!==modes[k])
  for(const k of changed) {
    if(modes[k]==='default') delete p.rules[subject].modes[k]
    else p.rules[subject].modes[k]=modes[k]
  }
  const affected=(r:any)=>changed.includes(r.tool) && [r.actor,r.profile,r.device,'unit:'+r.device].includes(subject)
  p.grants=p.grants.filter(g=>!affected(g))
  for(const r of p.requests) if(affected(r) && r.stage==='approved') r.stage='revoked'
  activity('owner','tool_policy_changed',subject,changed.join(', '))
}
export function toolsView() {
  const p=migrateTools()
  pruneRequests(p)
  return {
    registry, subjects:actors(), rules:p.rules, blocks:p.blocks, migrated_at:p.migrated_at,
    requests:p.requests.filter(r=>r.expires>clock() && ['owner','coordinator'].includes(r.stage) && liveRequest(r)),
    grants:p.grants.filter(g=>g.expires>clock()), integrations:integrationStatus(),
  }
}
export function ownerToolsAction(b:any) {
  const p=migrateTools()
  const t=S.tasks.find(t=>t.id===b.task_id)
  switch(b.op){
    case 'rules': setRules(b.subject,z.record(key,mode).parse(b.modes)); break
    case 'block': {
      ok(t)
      const tool=key.parse(b.tool)
      if (b.subject) ok(actors().some(a=>a.id===b.subject))
      if (!p.blocks.some(x=>x.task_id===t.id && x.tool===tool && x.subject===b.subject))
        p.blocks.push({task_id:t.id,tool,subject:b.subject,id:id('block')})
      activity('owner','tool_blocked',t.id,tool)
      break
    }
    case 'unblock': case 'revoke': {
      const arr=b.op==='unblock'?'blocks':'grants'
      ok(p[arr].some(x=>x.id===b.id))
      if (arr==='grants') {
        const removed=p.grants.find(g=>g.id===b.id)
        for (const r of p.requests)
          if (r.stage==='approved' && match(r,removed) && (!removed.task_id || removed.task_id===r.task_id) && !p.grants.some(g=>g.id!==removed.id && match(g,r) && g.expires>clock() && (!g.task_id || g.task_id===r.task_id))) r.stage='revoked'
      }
      p[arr]=p[arr].filter(x=>x.id!==b.id)
      break
    }
    case 'approve': case 'deny': {
      const r=p.requests.find(x=>x.id===b.id)
      deny(r && r.expires>clock() && ['owner','coordinator'].includes(r.stage))
      if (b.op==='deny') {r.stage='denied';activity('owner','tool_denied',r.task_id || '',r.tool);break}
      deny(r.stage==='owner' && liveRequest(r))
      if(r.wap){
        deny(nativeAllowed(r.actor,'propose_wap_change',{}))
        const change=proposal.parse(r.wap)
        if(change.mode==='create')createWap(change)
        else wapAction(change)
        r.stage='applied'
        break
      }
      if (r.change) {setRules(r.subject,{[r.tool]:r.change});r.stage='applied';break}
      deny(verdict(r)!=='deny')
      const scope=z.enum(['task','global']).parse(b.scope)
      if (scope==='task') ok(r.task_id)
      grant(r,scope,z.number().int().min(1).max(43200).parse(b.minutes))
      break
    }
    default: return vaultAction(b)
  }
  activity('owner','tool_'+b.op,b.id || '')
  save()
  return {ok:true}
}

function runContext(d:any,q:any) {
  const t=S.tasks.find(t=>t.id===q.task_id)
  const r=t?.runs.findLast(r=>!r.investigation)
  deny(!d.wap_state?.[t?.profile_id] && d.approved && !d.revoked && d.status==='online' && taskOpen(t) && r && r.id===q.run_id &&
    r.device_id===d.id && t.device_id===d.id && r.profile_id===t.profile_id && !r.ended_at &&
    ['sent','running'].includes(r.state) && r.handoff_revision===t.handoff?.revision &&
    d.active?.[r.profile_id]===r.version && S.profiles.some(p=>p.id===r.profile_id && !p.deleted && !p.disabled))
  return {actor:d.id,device:d.id,profile:r.profile_id,version:r.version,task_id:t.id,lead:lead(t),tool:q.tool}
}
// Preserve existing guide and task brief rights, subject to explicit restrictions.
export function bridgeAllowed(d:any,q:any,k:string) {
  if(!q.task_id && k==='wiki' && !d.harness_capabilities?.tool_access) {
    deny(!S.profiles.some(p=>configured(p.id,k)!=='default') && !policy().blocks.some(x=>x.tool===k))
    deny([d.id,'unit:'+d.id].every(s=>configured(s,k)==='default'))
    return
  }
  const c=runContext(d,{...q,tool:k})
  const states=[d.id,'unit:'+d.id,c.profile].map(s=>configured(s,k))
  const v=verdict(c)
  deny(v!=='deny' && (!states.includes('ask') || v==='allow'))
}
const usage:Record<keyof typeof registry,string>={
  tasks:'Task title and status',dictionary:'Selected dictionary count',goals:'Linked goal, criteria and progress',
  skills:'Skill tags',wiki:'ATC guide, optional topic ID',questions:'Task question status',blockers:'Task blocker status',
  activity:'Last task update',notifications:'Task notification count',devices:'Assigned device ID',
  profiles:'Assigned worker profile ID',coordinators:'Task lead ID',instructions:'Effective instructions',
  backups:'Count and latest backup time',settings:'Timezone, concurrency and mode',
  browser:'Read a public page by destination ID',passwords:'Vault availability only. Never send credentials.',
  telegram:'Send a fixed task alert to the configured owner chat'
}
export function optionsFor(c:any,operations:string[]=[]){
  const canRequest=!!c.device||operations.includes('request_tool')
  return keys.flatMap(tool=>{
    const access=verdict({...c,tool})
    if(access==='deny')return []
    const native=operations.filter(n=>!accessOperation(n)&&category(n)===tool)
    if(!canRequest&&!native.length)return []
    return [{tool,label:registry[tool],access,native,...(canRequest?{request_tool:{
      description:usage[tool],task_id_required:['goals','telegram'].includes(tool),
      input:tool==='browser'?['example','wiki','keepassxc','bitwarden']:tool==='wiki'?readAtcGuide().topics?.map(x=>x.id):null,
    }}:{})}]
  })
}
export function workerOptions(d:any,b:any){
  const q=z.strictObject({task_id:taskId,run_id:z.string().max(64)}).parse(b)
  const c=runContext(d,q)
  deny(c.lead && liveRequest(c))
  return {tools:optionsFor(c)}
}
export function workerAccess(d:any,b:any) {
  const q=z.strictObject({...request,task_id:taskId,run_id:z.string().max(64),input:z.string().max(1500).optional()}).parse(b)
  const c=runContext(d,q)
  deny(c.lead && liveRequest(c))
  return use(c,q,()=>runContext(d,q))
}
export function coordinatorAccess(actor:string,name:string,q:any,operations:string[]=[]) {
  if(name==='list_tool_options'){
    if(q.task_id)deny(S.tasks.some(t=>t.id===q.task_id && visible(t,actor)) && nativeAllowed(actor,'get_task',q))
    return {tools:optionsFor({actor,task_id:q.task_id},operations),controls:operations.filter(accessOperation)}
  }
  deny(canWrite(actor))
  if(name==='propose_wap_change'){
    deny(nativeAllowed(actor,name,q))
    const wap=proposal.parse(q.change)
    if(wap.mode!=='create')deny(S.devices.some(d=>d.id===wap.id&&d.approved&&!d.revoked) &&
      S.profiles.some(p=>p.id===wap.profile_id&&!p.deleted&&profile(p).version===wap.version))
    return enqueue({actor,tool:'profiles',wap},'owner',q.reason)
  }
  const p=policy()
  if (name==='list_tool_requests') return {
    tools:keys.filter(k=>configured(actor,k)!=='deny'),
    requests:p.requests.filter(r=>r.stage==='coordinator' && r.lead===actor && r.expires>clock() && liveRequest(r)),
  }
  if (name==='relay_tool_request') {
    const r=p.requests.find(r=>r.id===q.request_id)
    deny(r && r.lead===actor && r.device)
    return relay(r,q.decision)
  }
  if (name==='propose_tool_change') {
    const subject=q.subject || actor
    deny(actors().some(a=>a.id===subject))
    return enqueue({actor,subject,tool:q.tool,change:q.mode},'owner',q.reason)
  }
  const t=q.task_id && S.tasks.find(t=>t.id===q.task_id)
  if(q.task_id) deny(taskOpen(t) && visible(t,actor) && lead(t)===actor)
  return use({actor,tool:q.tool,task_id:q.task_id},q,()=>deny(canWrite(actor)))
}
async function use(c:any,q:any,recheck:Function) {
  const result=verdict(c)
  deny(result!=='deny')
  if(c.tool==='passwords') deny(!q.input)
  if(c.tool==='telegram' && !integrationStatus().telegram) return {status:'not_configured'}
  if (result!=='allow') return enqueue(c,result==='relay' && c.lead!=='owner'?'coordinator':'owner',q.reason)
  limit('tool-use:'+c.actor,60)
  const t=S.tasks.find(t=>t.id===c.task_id)
  const k=c.tool
  let value:any
  // Workers get a limited view for their own task. Native coordinator tools
  // retain the existing scope and resource checks for all broader operations.
  switch (k) {
    // PMFA approvals only expose service readiness. Never pass agent input to the vault.
    case 'passwords': value={available:integrationStatus().passwords,locked:true,agent_sign_in:false};break
    case 'instructions': {
      const {defaultsFor}=await import('./instructions.ts')
      recheck()
      deny(liveRequest(c) && verdict(c)==='allow')
      value={instructions:c.device?defaultsFor('workers',c.profile):defaultsFor('coordinators',c.actor)}
      break
    }
    case 'wiki': value=readAtcGuide(q.input || undefined);break
    case 'skills': value={skills:t?.skill_tags || [],available:[...new Set(S.tasks.filter(x=>!c.device && visible(x,c.actor) && nativeAllowed(c.actor,'get_task',{task_id:x.id})).flatMap(x=>x.skill_tags || []))].slice(0,100)};break
    case 'settings': value={timezone:S.settings.timezone,concurrency:S.settings.concurrency,mode:S.settings.mode};break
    case 'backups': value={count:S.backups.length,latest:S.backups[0]?.created_at};break
    case 'tasks': value=t?{id:t.id,title:t.title,status:t.status}: {hint:'Use search_tasks within your existing scope.'};break
    case 'questions': case 'blockers': value={waiting:t?.status==='waiting_for_answers',status:t?.status};break
    case 'activity': value={updated_at:t?.updated_at,status:t?.status};break
    case 'notifications': value={count:t?S.notifications.filter(n=>n.link===t.id && !n.cleared).length:0};break
    case 'profiles': value={profile_id:t?.profile_id};break
    case 'devices': value={device_id:t?.device_id};break
    case 'coordinators': value={coordinator:t?lead(t):c.actor};break
    case 'goals': {
      deny(t && visible(t,c.lead || c.actor))
      const context={...c,tool:'tasks'}
      deny(c.device ? verdict(context)!=='deny' && [c.device,'unit:'+c.device,c.profile].every(
        s=>configured(s,'tasks')!=='ask' || verdict(context)==='allow') : verdict(context)==='allow')
      const g=S.goals.find(g=>g.links.some(l=>l.task_id===t.id))
      value=g ? {title:g.title,criteria:g.criteria,status:g.status,needs_review:!!g.needs_review} : {linked:0}
      break
    }
    case 'dictionary': value={entries:t?.dictionary_review?.choices?.filter(x=>x.selected).length || 0};break
    default:
      value=await runIntegration(k,q.input || '',c)
      recheck()
      deny(liveRequest(c) && verdict(c)==='allow')
  }
  activity(c.actor,'tool_used',c.task_id || '',k)
  save()
  return {status:'allowed',tool:k,result:value}
}
