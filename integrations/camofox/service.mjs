import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
const dir=fileURLToPath(new URL('.',import.meta.url))
const run=process.env.ATC_RUN
const sock=run+'/browser.sock'
const sites={
  example:'https://example.org/',
  wiki:'https://github.com/tusx/agent-task-coordinator/wiki',
  keepassxc:'https://keepassxc.org/docs/',
  bitwarden:'https://bitwarden.com/help/',
}
const port=Number(process.env.ATC_CAMOFOX_PORT || 19478)
const base='http://127.0.0.1:'+port
const home=fs.mkdtempSync(tmpdir()+'/atc-browser-')
const env={HOME:home,PATH:'/usr/local/bin:/usr/bin:/bin',CAMOFOX_BIND_HOST:'127.0.0.1',CAMOFOX_PORT:String(port),
  CAMOUFOX_EXECUTABLE:process.env.CAMOUFOX_EXECUTABLE,CAMOFOX_BASE_URL:base,CAMOFOX_CRASH_REPORT_ENABLED:'false',
  CAMOFOX_ACCESS_KEY:randomUUID(),CAMOFOX_PROFILE_DIR:home+'/profiles',CAMOFOX_COOKIES_DIR:home+'/cookies',
  CAMOFOX_TRACES_DIR:home+'/traces',NODE_ENV:'production',LANG:'C.UTF-8'}
const server=spawn(process.execPath,[dir+'node_modules/@askjo/camofox-browser/server.js'],{env,cwd:home,stdio:'ignore'})
function cleanup() {
  server.kill()
  fs.rmSync(sock,{force:true})
  fs.rmSync(run+'/telegram.ready',{force:true})
  try { fs.rmSync(home,{recursive:true,force:true,maxRetries:2}) } catch {}
}
process.on('exit',cleanup)
process.on('SIGTERM',()=>server.kill())
server.on('exit',(_,signal)=>process.exit(signal==='SIGTERM'?0:1))
for(let n=0;;n++){
  if(n>=40)throw Error('Browser service unavailable')
  await new Promise(r=>setTimeout(r,250))
  try { if((await fetch(base+'/health',{signal:AbortSignal.timeout(700)})).ok) break } catch {}
}
async function browse(target) {
  if(!Object.hasOwn(sites,target)) throw Error('Destination not configured')
  const url=sites[target]
  const client=new Client({name:'atc',version:'1.2.0'})
  const transport=new StdioClientTransport({command:process.execPath,args:[dir+'node_modules/@askjo/camofox-browser-mcp/server.mjs'],
    env:{...env,CAMOFOX_USER_ID:randomUUID()},stderr:'ignore',cwd:home})
  let tabId
  async function call(name,args) {
    const res=await client.callTool({name:'camofox_'+name,arguments:args},undefined,{timeout:20000})
    if(res.isError) throw Error('Browser refused')
    return JSON.parse(res.content.find(x=>x.type==='text').text)
  }
  try {
    await client.connect(transport)
    const tab=await call('create_tab',{url})
    tabId=tab.tabId
    if(!tabId) throw Error('No tab')
    const data=await call('snapshot',{tabId})
    if(new URL(data.url).origin!==new URL(url).origin || typeof data.snapshot!=='string')throw Error('Unexpected page')
    return {source:url,untrusted_text:data.snapshot.slice(0,6000)}
  } finally {
    if(tabId) await call('close_tab',{tabId}).catch(()=>{})
    await client.close()
  }
}
const telegram=process.env.ATC_TELEGRAM_BOT_TOKEN && process.env.ATC_TELEGRAM_CHAT_ID
if (telegram) fs.writeFileSync(run+'/telegram.ready','')
else fs.rmSync(run+'/telegram.ready',{force:true})
async function notify(task) {
  if(!telegram || !/^(tsk|sub)_[a-f0-9]{32}$/.test(task)) throw Error('Disabled')
  const res=await fetch('https://api.telegram.org/bot'+process.env.ATC_TELEGRAM_BOT_TOKEN+'/sendMessage',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chat_id:telegram,text:'ATC update requested for task '+task.slice(-8)+'. Open ATC to review.'})})
  if(!res.ok) throw Error('Unavailable')
  return {sent:true}
}
let busy=false
fs.rmSync(sock,{force:true})
process.umask(0o077)
createServer(async(req,res)=>{
  if(busy || req.method!=='POST' || !['/browser','/telegram'].includes(req.url)){res.writeHead(403).end();return}
  busy=true
  try{
    let raw=''
    for await(const b of req){raw+=b;if(raw.length>1024)throw Error()}
    const q=JSON.parse(raw)
    const result=req.url==='/browser'?await browse(q.target):await notify(q.task)
    res.end(JSON.stringify(result))
  }catch{res.writeHead(503).end()}finally{busy=false}
}).listen(sock)
