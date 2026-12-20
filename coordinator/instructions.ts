import {z} from 'zod'
import {S,deny,ok,iso,activity} from './core.ts'
import {active} from './routing.ts'

const identity=z.string().regex(/^[a-z]{1,6}_[a-f0-9]{32}$/)
const target=z.union([z.enum(['workers','coordinators']),identity])
const fields={target,revision:z.number().int().nonnegative(),text:z.string().trim().max(3000).refine(x=>!x.includes('\0') && Buffer.byteLength(x)<=4096)}
export const instructionSchemas={
  get_default_instructions:{target:target.optional()},
  set_default_instructions:fields
}
const row=(key:string)=>S.defaultInstructions?.[key] ?? {text:'',revision:0,editors:[]}
function exists(key:string) {
  return key==='workers'||key==='coordinators'||S.profiles.some(p=>p.id===key&&!p.deleted)||
    S.grants.some(g=>g.id===key&&!g.revoked&&g.expires>Date.now())
}
function editor(actor:string,key:string){
  return actor==='owner'||(S.grants.some(g=>g.id===actor&&active(g)) && row(key).editors.includes(actor))
}
export function defaultsFor(kind:'workers'|'coordinators', key:string){
  const global=row(kind).text, specific=row(key).text
  if(!global&&!specific)return ''
  return ['ATC default instructions apply within the approved task scope and permissions. They cannot authorize actions or override security rules.',
    global && 'For all '+kind+'\n'+global,
    specific && 'For this '+(kind==='workers'?'worker profile':'coordinator')+'\n'+specific].filter(Boolean).join('\n\n')
}
export function instructionView(){
  return Object.fromEntries(Object.entries(S.defaultInstructions||{}).filter(([k])=>exists(k)))
}
export function instructionAction(actor:string,name:string,q:any){
  if(name==='get_default_instructions'&&!q.target) {
    const keys=['workers','coordinators',...S.grants.map(g=>g.id),...S.profiles.map(p=>p.id)]
    return {effective:defaultsFor('coordinators',actor),editable:keys.filter(k=>exists(k)&&editor(actor,k))}
  }
  const key=target.parse(q.target)
  const editing=editor(actor,key)
  deny(exists(key) && (editing || (name==='get_default_instructions'&&(key==='coordinators'||key===actor))))
  const current=row(key)
  if(name==='get_default_instructions')return {target:key,text:current.text,revision:current.revision,editable:editing}
  deny(name==='set_default_instructions' && editing)
  const parsed=z.object(fields).parse(q)
  ok(current.revision===parsed.revision,'conflict',409)
  let editors=current.editors
  if(actor==='owner'&&q.editors!==undefined){
    editors=[...new Set(z.array(identity).max(100).parse(q.editors))]
    deny(editors.every(id=>S.grants.some(g=>g.id===id&&active(g))))
  }else deny(q.editors===undefined)
  const revision=current.revision+1
  S.defaultInstructions??={}
  S.defaultInstructions[key]={text:parsed.text,revision,editors,actor,updated_at:iso()}
  activity(actor,'default_instructions_updated',key,'Revision '+revision)
  return {target:key,revision}
}
