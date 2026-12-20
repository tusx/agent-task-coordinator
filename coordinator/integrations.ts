import fs from 'node:fs'
import http from 'node:http'
import { deny, ok, activity } from './core.ts'

const base = process.env.ATC_TOOLS_RUN || '/run/atc-tools'
const endpoint = (name:string) => base+(name==='vault'?'/vault/':'/public/')+name+'.sock'
const ready = (name:string) => fs.existsSync(endpoint(name))
export function integrationStatus() {
  return { browser:ready('browser'), telegram:ready('browser') && fs.existsSync(base+'/public/telegram.ready'),
    passwords:ready('vault') }
}
function invoke(service:string,path:string,payload:any): Promise<any> {
  ok(ready(service),'unavailable',409)
  const body=Buffer.from(JSON.stringify(payload))
  return new Promise((resolve,reject)=>{
    const failed=()=>reject(Object.assign(new Error('integration failed'),{public:true,
      code:service==='vault'?'vault_unavailable':'integration_unavailable',status:503}))
    const req=http.request({socketPath:endpoint(service),method:'POST',path,timeout:25000,
      headers:{'Content-Length':body.length,'Content-Type':'application/json'}},res=>{
      let buf=''
      res.on('data',chunk=>{buf+=chunk;if(buf.length>24*1024*1024) req.destroy()})
      res.on('error',failed)
      res.on('end',()=>{
        if (res.statusCode!==200) return failed()
        try {resolve(JSON.parse(buf))}catch{failed()}
      })
    })
    req.on('timeout',()=>req.destroy())
    req.on('error',failed)
    req.end(body)
  })
}
export async function vaultAction(b:any) {
  ok(['import','create','add','inspect','export','remove','list'].includes(b.op))
  const {op,id,master,data,keyfile,label,login,password,totp}=b
  const result=await invoke('vault','/',{op,id,master,data,keyfile,label,login,password,totp})
  if(op!=='list') activity('owner','vault_'+op)
  return result
}
export async function runIntegration(k:string,input:string,c:any) {
  deny(k==='browser' || k==='telegram')
  const target=input || 'example'
  if(k==='browser') ok(['example','wiki','keepassxc','bitwarden'].includes(target))
  if(k==='telegram') deny(!input && c.task_id && integrationStatus().telegram)
  return invoke('browser','/'+k,{target,task:c.task_id})
}
