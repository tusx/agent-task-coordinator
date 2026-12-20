import {S,activity,clock,deny,find,label,ok,profile,editProfile,officialDefinition} from './core.ts'
import {approvedReload,idleForReload} from './profile-reload.ts'
import {isDeepStrictEqual} from 'node:util'

export const presets={
  codex:{name:'Codex',args:officialDefinition('codex').args},
  claude:{name:'Claude Code',args:officialDefinition('claude').args},
  agy:{name:'Antigravity',args:['--no-server','--disable-slash-commands','--print','{prompt}']},
  hermes:{name:'Hermes Agent',args:['chat','--quiet','--cli','-q','{prompt}']},
  opencode:{name:'OpenCode',args:['run','{prompt}']},
  gemini:{name:'Gemini CLI',args:['--prompt','{prompt}']},
}
function definition(key:string,name:string){
  if(key==='codex'||key==='claude')return {...officialDefinition(key),name}
  return {name,executable:key,args:presets[key].args,resume:[],env:[],models:[],interrupt:'SIGINT',
    plan_mode:'none',adapter:'custom',bridge:false,limit_patterns:['rate_limit_error','insufficient_quota','out of credits']}
}
export function createWap(b:any){
  ok(Object.hasOwn(presets,b.preset))
  const name=label.parse(b.name)
  ok(!S.profiles.some(p=>!p.deleted&&profile(p).name.toLowerCase()===name.toLowerCase()),'conflict',409)
  const kind=['claude','codex'].includes(b.preset)?'official_'+b.preset:'custom'
  const p=editProfile(definition(b.preset,name),undefined,kind)
  p.preset=b.preset
  return {id:p.id,version:profile(p).version}
}
export function presetFor(p:any){
  const {version,created_at,...def}=p.versions.at(-1)
  const name=p.preset || (p.kind.startsWith('official_')?def.adapter:'')
  return Object.hasOwn(presets,name)&&isDeepStrictEqual(def,definition(name,def.name))?name:''
}
function ready(d:any,p:any){
  const preset=presetFor(p)
  return !!preset && d.harness_capabilities?.wap===true && d.available?.includes(preset) &&
    !d.revoked && d.approved && !p.disabled && !p.deleted && d.compatible && d.status==='online'
}
export function wapAction(b:any){
  const d=find(S.devices,b.id), p=find(S.profiles,b.profile_id), v=profile(p)
  deny(d.approved&&!d.revoked&&!p.deleted)
  ok(v.version===b.version && !d.profile_reload && !d.pending && !S.tasks.some(t=>
    t.runs.some(r=>r.device_id===d.id && r.profile_id===p.id && ['running','interrupting','sent'].includes(r.state)&&!r.ended_at)), 'conflict',409)
  d.wap_state??={}
  const old=d.wap_state[p.id]
  const active=d.active[p.id]
  if(b.mode==='install'){
    ok(ready(d,p) && (!d.wap_request||d.wap_request.expires<=clock()),'unavailable',409)
    d.wap_request={id:p.id,version:v.version,expires:clock()+120000}
    delete d.wap_failed
  }else if(b.mode==='cancel'){
    deny(d.wap_request?.id===p.id)
    delete d.wap_request
  }else if(b.mode==='enable'){
    deny(old==='disabled' && active && !p.disabled)
    delete d.wap_state[p.id]
  }else{
    deny(['disabled','revoked'].includes(b.mode) && active && old!=='revoked')
    ok(d.default_profile!==p.id && !(S.settings.default_device===d.id&&S.settings.default_profile===p.id),'conflict',409)
    if(d.wap_request?.id===p.id)delete d.wap_request
    d.wap_state[p.id]=b.mode
  }
  activity('owner','wap_'+b.mode,d.id,p.id)
  return {ok:true}
}
export function nextWap(d:any,now:number){
  const req=d.wap_request
  if(!req)return
  const p=S.profiles.find(x=>x.id===req.id)
  if(req.expires<=now || !p || req.version!==profile(p).version || !ready(d,p)){
    delete d.wap_request
    return
  }
  if(!idleForReload(d,S.tasks,now))return
  delete d.wap_request
  return p
}
export function deviceWaps(){
  return S.devices.filter(d=>d.approved||d.revoked).map(d=>({
    id:d.id,profiles:S.profiles.filter(p=>!p.deleted).map(p=>{
      const v=profile(p), active=d.active?.[p.id], loaded=d.status==='online'?d.loaded?.[p.id]:null
      const supported=d.harness_capabilities?.idle_profile_reload===true
      const eligible=approvedReload(p.versions.find(x=>x.version===active),p.versions.at(-1),p.kind)
      const approved=p.auto_reload_approval?.approved_by==='owner'&&p.auto_reload_approval?.version===v.version
      const state=d.revoked?'revoked':d.wap_state?.[p.id] || (p.disabled?'disabled':active?'enabled':'not_added')
      const pending=d.wap_request?.id===p.id&&d.wap_request.expires>clock()
      const working=d.profile_reload?.profile_id===p.id
      const preset=presetFor(p)
      const harness=Object.hasOwn(presets,v.executable)?v.executable:''
      const installed=!harness || d.available?.includes(harness)
      const label=working?'Reload in progress':pending?'Approved · waiting for idle':
        d.wap_failed===p.id?'Activation refused · check the device':
        d.revoked?'Device revoked':state==='revoked'?'Access revoked · new approval required':
        p.disabled?'Disabled globally':state==='disabled'?'Disabled on device':
        d.status!=='online'?'Device offline':!installed?'Harness not detected':
        !active?'Profile approval required':
        active===v.version?(d.compatible && active===loaded?'Latest profile applied':'Waiting for device confirmation'):
        !eligible||!supported?'Manual reload required':!approved?'Waiting for profile approval':
        'Automatic reload pending · waiting for idle'
      return {id:p.id,name:v.name,latest_version:v.version,active_version:active||null,confirmed_version:loaded||null,
        label,state,pending,working,preset,can_install:!!ready(d,p),auth:harness&&d.status==='online'&&installed?d.harness_auth?.[harness]||'unknown':null,
        default_profile:d.default_profile===p.id||(S.settings.default_device===d.id&&S.settings.default_profile===p.id)}
    })
  }))
}
