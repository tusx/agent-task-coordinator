const assert = require('node:assert/strict')
const { createHash, createHmac, randomBytes } = require('node:crypto')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const http = require('node:http'), net = require('node:net')
const { spawn } = require('node:child_process'), { once } = require('node:events')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atc-worker-web-'))
const host = 'atc.example.com', origin = 'https://' + host, resource = origin + '/mcp'
const port = 19390, socketPath = path.join(dir, 'setup')
const clockFile = path.join(dir, 'clock'), preload = path.join(dir, 'test-clock.cjs')
let tick = Math.floor(Date.now()/30000)*30000 + 1500, checks = 0, cookie = ''
fs.writeFileSync(clockFile, String(tick), {mode:0o600})
fs.writeFileSync(preload, 'const fs=require("node:fs"); Date.now=()=>Number(fs.readFileSync(process.env.TEST_CLOCK_FILE,"utf8"));')
const proc = spawn(process.execPath, ['--require', preload, '--experimental-strip-types', process.env.ATC_TEST_SERVER || 'coordinator/server.ts'], {
  env: {...process.env, ATC_TEST_LOCAL:'1', PORT:String(port), ATC_SETUP_SOCKET:socketPath,
    ATC_DATA:path.join(dir,'data'), ATC_BACKUPS:path.join(dir,'backups'), TEST_CLOCK_FILE:clockFile, ATC_RELEASE_REPO:''},
  stdio:['ignore','pipe','inherit'],
})
function otp(seed) {
  const bits = Array.from(seed, c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('')
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.floor(tick/30000)))
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map(v=>parseInt(v,2)))).update(b).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6,'0')
}
const check = (...args) => {assert.equal(...args); checks++}
function call(route, {body, form, owner, token, expected=200}={}) {
  return new Promise((resolve,reject)=>{
    const data = body === undefined ? undefined : form ? new URLSearchParams(body).toString() : JSON.stringify(body)
    const headers = {host, 'x-forwarded-proto':'https', origin}
    if (data !== undefined) Object.assign(headers,{'content-type':form?'application/x-www-form-urlencoded':'application/json','content-length':Buffer.byteLength(data)})
    if (owner) headers.cookie=cookie
    if (token) headers.authorization='Bearer '+token
    const req=http.request({hostname:'127.0.0.1',port,path:route,method:data===undefined?'GET':'POST',headers},res=>{
      const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>{
        try {check(res.statusCode,expected,route.split('?')[0]+' '+(body?.action||''))
          if (res.headers['set-cookie']) cookie=res.headers['set-cookie'][0].split(';')[0]
          const raw=Buffer.concat(chunks).toString()
          resolve({data:raw?JSON.parse(raw):{},location:res.headers.location})
        } catch(e){reject(e)}
      });res.on('error',reject)
    });req.on('error',reject);req.end(data)
  })
}
const api=(action,body,owner=true,expected=200)=>call('/api',{body:{action,...body},owner,expected}).then(x=>x.data)
const WebSocket = require(process.env.ATC_WS_MODULE || '../coordinator/node_modules/ws')
let ws
const local = (name, harness='codex') => new Promise((resolve,reject)=>{
  const conn=net.connect(socketPath+'.local-worker')
  let raw=''
  conn.on('connect',()=>conn.write(JSON.stringify({name,platform:'linux/amd64',harness,available:['codex','claude']})+'\n'))
  conn.on('data',b=>raw+=b)
  conn.on('end',()=>resolve(JSON.parse(raw)))
  conn.on('error',reject)
})
const device=(route,body,token,expected=200)=>call('/device/'+route,{body,token,expected}).then(r=>r.data)
async function main() {
  await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error('server failed')})])
  check(fs.statSync(socketPath+'.local-worker').mode&0o777,0o600)
  check((await local('Before owner')).error,'refused')
  const socket=net.connect(socketPath),code=String((await once(socket,'data'))[0]).trim().split(' ').at(-1)
  const password=randomBytes(20).toString('hex')
  const e=await api('enroll',{code,username:'fixture',password},false)
  await api('register',{ref:e.ref,otp:otp(e.seed)},false)
  const fresh=()=>{tick+=30000;fs.writeFileSync(clockFile,String(tick));return otp(e.seed)}
  const pending=await local('Debian fixture')
  assert.match(pending.id,/^dev_/)
  const data={id:pending.id,ticket:pending.ticket}
  const bad={...data,ticket:'bad'}
  check((await local('Duplicate')).error,'refused')
  check((await device('claim',data)).pending,true)
  await device('claim',bad,undefined,403)
  await device('profiles/fetch',{},undefined,403)
  await api('approve_device',{id:pending.id},false,403)
  await api('approve_device',{id:pending.id,otp:otp(e.seed),password},true,403)
  await api('approve_device',{id:pending.id,otp:fresh(),password:'wrong password'},true,403)
  await api('approve_device',{id:pending.id,otp:otp(e.seed)},true,403)
  await api('approve_device',{id:pending.id,otp:fresh(),password})
  const {key}=await device('claim',data)
  await device('claim',data,undefined,403)
  if(process.env.ATC_TEST_WAP_BINARY){
    const base=path.join(dir,'.local/share/atc-device')
    fs.mkdirSync(base,{recursive:true,mode:0o700})
    fs.writeFileSync(path.join(base,'config.json'),JSON.stringify({ID:pending.id,URL:'http://127.0.0.1:'+port,Key:key}),{mode:0o600})
    fs.writeFileSync(path.join(dir,'hermes'),'#!/bin/sh\nexit 1\n',{mode:0o700})
    const bin=spawn(process.env.ATC_TEST_WAP_BINARY,['serve'],{cwd:dir,env:{HOME:dir,PATH:dir},stdio:'ignore'})
    const waitFor=async fn=>{
      for(let j=0;j<65;j++){
        const state=await api('state',{})
        if(fn(state)) return state
        await new Promise(done=>setTimeout(done,120))
      }
      throw Error('device confirmation timed out')
    }
    try{
      await waitFor(s=>s.devices[0].available.includes('hermes') && s.devices[0].harness_capabilities.wap)
      const profile=await api('wap_create',{name:'Hermes',preset:'hermes',otp:fresh()})
      const request={id:pending.id,profile_id:profile.id,version:profile.version}
      await api('wap_device',{...request,mode:'install',otp:fresh()})
      // Trigger a fresh hello without waiting for the 30 second heartbeat.
      fs.writeFileSync(path.join(base,'profiles.json'),'{}',{mode:0o600})
      const status=s=>s.device_profile_statuses[0].profiles.find(p=>p.id===profile.id)
      await waitFor(s=>status(s)?.confirmed_version===profile.version && status(s)?.state==='enabled')
      const installed=JSON.parse(fs.readFileSync(path.join(base,'profiles.json')))[profile.id]
      assert.deepEqual(installed.Args,['chat','--quiet','--cli','-q','{prompt}'])
      for(const [mode,expected] of [['disabled','disabled'],['enable','enabled'],['revoked','revoked']]){
        await api('wap_device',{...request,mode,otp:fresh()})
        check(status(await api('state',{})).state,expected)
      }
      await api('instruction_save',{target:'workers',text:'Test only',revision:0,editors:[],otp:fresh()})
      check((await api('state',{})).default_instructions.workers.text,'Test only')
      console.log('PASS isolated server + Go worker, OTP, approved preset installed, loaded version confirmed, disable/enable/revoke and instructions')
    } finally {
      if(bin.exitCode===null){bin.kill();await once(bin,'exit')}
    }
    return
  }
  const rogue = new WebSocket('ws://127.0.0.1:'+port+'/device/ws')
  await new Promise((resolve,reject)=>{
    rogue.once('error',e=>{try{assert.match(e.message,/401/);resolve()}catch(e){reject(e)}})
    rogue.once('open',()=>reject(Error('anonymous websocket upgraded')))
  })
  ws=new WebSocket('ws://127.0.0.1:'+port+'/device/ws',{headers:{Authorization:'Bearer '+key}})
  await once(ws,'open')
  ws.send(JSON.stringify({seq:1,id:'fixture',type:'hello',payload:{version:'1.2.0',available:['claude','codex'],active:{}}}))
  let state
  for(let i=0;i<25;i++){state=await api('state',{});if(state.devices[0].status==='online')break;await new Promise(r=>setTimeout(r,20))}
  check(state.devices[0].status,'online')
  const codex=state.profiles.find(p=>p.kind==='official_codex')
  const claude=state.profiles.find(p=>p.kind==='official_claude')
  const approval=(p,otp)=>({id:pending.id,profile_id:p.id,version:p.version,otp,password})
  const fetch=()=>device('profiles/fetch',{},key)
  const activate=(p,expected=200)=>device('profiles/activate',{id:p.id,version:p.version,confirm:true,web:true},key,expected)
  check((await fetch()).web_approval,null)
  await activate(codex,403)
  await api('approve_profile_web',approval(codex),false,403)
  await api('approve_profile_web',approval(codex,otp(e.seed)),true,403)
  await api('approve_profile_web',approval(claude,fresh()),true,403)
  await api('approve_profile_web',approval({...codex,version:claude.version},fresh()),true,403)
  await api('approve_profile_web',approval(codex,fresh()))
  tick+=121000;fs.writeFileSync(clockFile,String(tick))
  check((await fetch()).web_approval,null)
  await activate(codex,403)
  await api('approve_profile_web',approval(codex,fresh()))
  check((await fetch()).web_approval.id,codex.id)
  await activate(claude,403)
  check((await activate(codex)).adapter,'codex')
  await activate(codex,403)
  await device('profiles/confirm',{id:codex.id,version:codex.version},key)
  await device('profiles/confirm',{id:codex.id,version:codex.version},key,403)
  state=await api('state',{})
  check(state.settings.default_device,pending.id)
  check(state.settings.default_profile,codex.id)
  check(state.profiles.find(p=>p.id===claude.id).devices[0].state,'pending_activation')
  check(state.tasks.length,0)
  const raw=JSON.stringify(state)
  for(const secret of [key,pending.ticket,password,e.seed,code]) check(raw.includes(secret),false)
  check(state.activity.some(a=>a.action==='device_approval_refused'),true)
  check(state.activity.some(a=>a.action==='device_profile_web_approved'),true)
  check(state.activity.some(a=>a.action==='device_profile_activated'),true)
  await api('revoke_device',{id:pending.id})
  await device('profiles/fetch',{},key,403)
  console.log('PASS '+checks+' assertions: owner reauthentication, bound single-use pairing and activation, expiry, audit redaction, no task dispatch, revoke')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(ws)ws.terminate()
  if(proc.exitCode===null){proc.kill();await once(proc,'exit')}
  fs.rmSync(dir,{recursive:true,force:true})
})
