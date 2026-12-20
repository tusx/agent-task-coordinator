const assert = require('node:assert/strict')
const { createHash, createHmac, randomBytes } = require('node:crypto')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const http = require('node:http'), net = require('node:net')
const { spawn } = require('node:child_process'), { once } = require('node:events')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atc-clients-'))
const host = 'atc.example.com', origin = 'https://' + host, resource = origin + '/mcp'
const callback = 'https://fixture.example/oauth/callback'
const port = 19389, socketPath = path.join(dir, 'setup')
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
const verifier=randomBytes(32).toString('base64url')
const challenge=createHash('sha256').update(verifier).digest('base64url')
const stage=(client_id,params={},expected=303)=>call('/authorize?'+new URLSearchParams({
  client_id, redirect_uri:callback, response_type:'code', state:'fixture', resource,
  code_challenge:challenge, code_challenge_method:'S256',...params}),{expected})
const approve=(ref,role,owner=true,expected=303)=>call('/consent',{body:{ref,role},form:true,owner,expected})
const rpc=(method,token,expected=200)=>call('/mcp',{body:{jsonrpc:'2.0',id:1,method,params:{}},token,expected})
async function main() {
  await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>{throw Error('server failed to start')})])
  const sock=net.connect(socketPath), code=String((await once(sock,'data'))[0]).trim().split(' ').at(-1)
  const password=randomBytes(20).toString('hex')
  const enrollment=await api('enroll',{code,username:'fixture',password},false)
  await api('register',{ref:enrollment.ref,otp:otp(enrollment.seed)},false)
  const fresh=()=>{tick+=30000;fs.writeFileSync(clockFile,String(tick));return otp(enrollment.seed)}
  const create=(scope,uris=[callback], owner=true,expected=200,code)=>api('coordinator_client_create',
    {name:'Synthetic '+(scope==='atc:write'?'Full':'Read'),scope,redirect_uris:uris,otp:code},owner,expected)
  await create('atc:write',[callback],false,403)
  await create('atc:write',[callback],true,403,otp(enrollment.seed))
  for (const uri of ['http://fixture.example/cb','https://fixture.example/*','https://fixture.example/%2a',
      callback+'#frag','https://user@fixture.example/cb','https://fixture.example/cb?state=bad','https://fixture.example/a/../cb'])
    await create('atc:read',[uri],true,400,fresh())
  const full=await create('atc:write',[callback,'https://second.example/callback'],true,200,fresh())
  const read=await create('atc:read',[callback],true,200,fresh())
  check(full.scope,'atc:write');check(read.scope,'atc:read');check(full.resource,resource);check('client_secret' in full,false)
  // Move beyond the sensitive-action rate window that the invalid-entry test intentionally exercised.
  tick+=310000;fs.writeFileSync(clockFile,String(tick))
  const dcr=(await call('/register',{body:{redirect_uris:[callback],token_endpoint_auth_method:'none',scope:'atc:read'},expected:201})).data
  check(dcr.scope,'atc:read')
  await stage(dcr.client_id)
  const listed=(await api('state',{})).clients
  check(listed.find(c=>c.id===dcr.client_id).kind,'dynamic')
  check(listed.find(c=>c.id===full.client_id).kind,'manual')
  await stage(read.client_id,{scope:'atc:write'},400)
  await stage(full.client_id,{scope:'atc:read'},400)
  await stage(full.client_id,{redirect_uri:callback+'?anything=1'},400)
  await stage(full.client_id,{code_challenge_method:'plain'},400)
  await stage(full.client_id,{resource:origin+'/wrong'},400)
  await rpc('initialize',undefined,401)
  const ref=async id=>new URL((await stage(id)).location,origin).searchParams.get('consent')
  const auth=async(client,role)=>{
    const refId=await ref(client.client_id)
    const state=await api('state',{ref:refId})
    check(state.consent.scope,client.scope);check(state.consent.fixed_scope,true)
    await approve(refId,role,false,403)
    await approve(refId,role==='full'?'read':'full',true,403)
    const url=new URL((await approve(refId,role)).location)
    check(url.origin+url.pathname,callback)
    const params={grant_type:'authorization_code',client_id:client.client_id,resource,redirect_uri:callback,code:url.searchParams.get('code'),code_verifier:verifier}
    const token=(extra,expected)=>call('/token',{body:{...params,...extra},form:true,expected})
    await token({code_verifier:'a'.repeat(43)},400)
    if (role==='read') await token({scope:'atc:write'},400)
    const keys=(await token({},200)).data
    await token({},400)
    check(keys.scope,client.scope)
    check((await rpc('initialize',keys.access_token)).data.result.serverInfo.name,'atc')
    const names=(await rpc('tools/list',keys.access_token)).data.result.tools.map(t=>t.name)
    check(names.includes('create_task'),role==='full')
    check(names.includes('get_task'),true)
    return {keys,code:params.code}
  }
  const f=await auth(full,'full'), rd=await auth(read,'read')
  const invoke=async(token,name,args={},expected=200)=>(await call('/mcp',{body:{jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}},token,expected})).data.result
  const parsed=result=>JSON.parse(result.content[0].text)
  const change={change:{mode:'create',name:'Hermes Test',preset:'hermes'},reason:'Owner requested'}
  await invoke(randomBytes(32).toString('base64url'),'list_tool_options',{},401)
  await invoke(rd.keys.access_token,'propose_wap_change',change,403)
  await invoke(rd.keys.access_token,'set_default_instructions',{target:'workers',text:'test',revision:0},403)
  const options=parsed(await invoke(f.keys.access_token,'list_tool_options'))
  check(options.tools.length,Object.keys((await api('state',{})).tools.registry).length)
  check(options.tools.find(x=>x.tool==='browser').request_tool.input.includes('wiki'),true)
  check(parsed(await invoke(rd.keys.access_token,'get_wap_options')).presets.length,6)
  check((await invoke(f.keys.access_token,'set_default_instructions',{target:'workers',text:'test',revision:0})).isError,true)
  check((await invoke(f.keys.access_token,'propose_wap_change',{...change,change:{...change.change,args:['unexpected']}})).isError,true)
  const request=parsed(await invoke(f.keys.access_token,'propose_wap_change',change))
  check(request.status,'owner')
  const approved={op:'approve',id:request.request_id}
  await api('tools_manage',approved,true,403)
  check((await api('state',{})).profiles.some(x=>x.name==='Hermes Test'),false)
  await api('tools_manage',{...approved,otp:fresh()})
  check((await api('state',{})).profiles.some(x=>x.name==='Hermes Test'),true)
  await api('tools_manage',{...approved,otp:fresh()},true,403)
  const pending=await ref(full.client_id)
  await api('coordinator_client_revoke',{client_id:full.client_id},false,403)
  await api('coordinator_client_revoke',{client_id:full.client_id},true,403)
  await api('coordinator_client_revoke',{client_id:full.client_id,otp:fresh()})
  await rpc('tools/list',f.keys.access_token,401)
  await invoke(f.keys.access_token,'propose_wap_change',change,401)
  await rpc('tools/list',rd.keys.access_token)
  await stage(full.client_id,{},400)
  await approve(pending,'full',true,403)
  await call('/token',{body:{grant_type:'refresh_token',client_id:full.client_id,resource,refresh_token:f.keys.refresh_token},form:true,expected:400})
  const final=await api('state',{})
  check(final.clients.find(c=>c.id===full.client_id).status,'Revoked')
  for(const action of ['coordinator_client_created','registration','consent','connect','coordinator_client_revoked','coordinator_oauth_refused'])
    check(final.activity.some(a=>a.action===action),true,action)
  const audit=JSON.stringify(final.activity)
  for(const secret of [password,code,enrollment.seed,verifier,f.code,f.keys.access_token,f.keys.refresh_token,rd.keys.access_token,rd.keys.refresh_token])
    check(audit.includes(secret),false,'Activity exposed synthetic sensitive data')
  console.log('PASS '+checks+' assertions: owner and fresh TOTP, manual scopes, HTTPS callbacks, DCR, PKCE/resource, MCP tools, token revocation and redacted Activity')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(proc.exitCode===null){proc.kill();await once(proc,'exit')}fs.rmSync(dir,{recursive:true,force:true})})
