import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import {tmpdir} from 'node:os'
const tmp=mkdtempSync(tmpdir()+'/atc-permissions-')
process.env.ATC_DATA=tmp+'/state'
process.env.ATC_BACKUPS=tmp+'/backups'
const {S,id,clock}=await import('../coordinator/core.ts')
const {migrateTools,ownerToolsAction,workerAccess,workerOptions,coordinatorAccess,toolsView,bridgeAllowed}=await import('../coordinator/access.ts')
const {catalog,tool}=await import('../coordinator/tasks.ts')
const owner='https://atc.test'
S.owner={origin:owner}
const client_id=id('client')
S.clients=[{client_id,origin:owner,name:'Tester'}]
const grant=()=>({id:id('crd'),client_id,resource:owner+'/mcp',scope:'atc:write',expires:clock()+100000})
const [g,h]=S.grants=[grant(),grant()]
const p={id:id('prf'),versions:[{version:'v1',name:'Test profile'}]}
S.profiles=[p]
const d={id:id('dev'),name:'Device',approved:true,status:'online',active:{[p.id]:'v1'}}
S.devices=[d]
const task=()=>({id:id('tsk'),status:'running',created_by:g.id,title:'Demo',device_id:d.id,profile_id:p.id,
  runs:[{id:id('run'),version:'v1',device_id:d.id,profile_id:p.id,state:'running'}]})
const [a,b]=S.tasks=[task(),task()]
const call=(t,k='settings')=>workerAccess(d,{task_id:t.id,run_id:t.runs[0].id,tool:k})
const relay=(r,actor=g.id,decision='relay')=>coordinatorAccess(actor,'relay_tool_request',{request_id:r.request_id,decision})
const allow=(r,scope='task')=>ownerToolsAction({op:'approve',id:r.request_id,scope,minutes:5})
const deny=e=>e.code==='forbidden'
try{
 const before=JSON.stringify(S.grants)
 const state=migrateTools()
 assert.equal(migrateTools(),state)
 assert.equal(JSON.stringify(S.grants),before)
 assert.equal(Object.keys(state.rules).length,5)
 assert.ok(catalog(true,g.id).some(x=>x.name==='request_tool'))
 assert.ok(!catalog(false,g.id).some(x=>x.name==='request_tool'))
 assert.throws(()=>tool(g.id,false,'request_tool',{tool:'wiki'}),deny)
 const scope={task_id:a.id,run_id:a.runs[0].id}
 assert.equal(workerOptions(d,scope).tools.length,Object.keys(toolsView().registry).length)
 assert.throws(()=>workerOptions(d,{...scope,run_id:b.runs[0].id}),deny)
 const r=await call(a)
 assert.equal(r.status,'coordinator')
 assert.equal((await call(a)).request_id,r.request_id)
 assert.equal(coordinatorAccess(h.id,'list_tool_requests',{}).requests.length,0)
 assert.throws(()=>relay(r,h.id),deny)
 assert.throws(()=>allow(r),deny)
 assert.equal(relay(r).status,'owner')
 allow(r)
 assert.equal((await call(a)).status,'allowed')
 const other=await call(b)
 assert.equal(other.status,'coordinator')
 relay(other)
 allow(other,'global')
 ownerToolsAction({op:'revoke',id:state.grants.find(x=>x.task_id===a.id).id})
 assert.equal((await call(a)).status,'allowed')
 const c=task()
 S.tasks.push(c)
 const cr=await call(c)
 assert.equal(cr.status,'coordinator')
 assert.equal(relay(cr).status,'approved')
 assert.equal((await call(c)).status,'allowed')
 state.grants[0].expires=clock()-1
 assert.notEqual((await call(a)).status,'allowed')
 ownerToolsAction({op:'block',task_id:b.id,tool:'settings'})
 await assert.rejects(call(b),deny)
 ownerToolsAction({op:'rules',subject:'unit:'+d.id,modes:{wiki:'deny'}})
 await assert.rejects(call(a,'wiki'),deny)
 assert.throws(()=>bridgeAllowed(d,{task_id:a.id,run_id:a.runs[0].id},'wiki'),deny)
 ownerToolsAction({op:'rules',subject:p.id,modes:{skills:'deny'}})
 await assert.rejects(call(a,'skills'),deny)
 assert.ok(!workerOptions(d,scope).tools.some(x=>['skills','wiki'].includes(x.tool)))
 assert.ok(!catalog(true,g.id).some(t=>t.name==='disable_profile'||t.name==='set_default_instructions'))
 assert.throws(()=>tool(g.id,true,'disable_profile',{profile_id:p.id}),deny)
 ownerToolsAction({op:'rules',subject:g.id,modes:{wiki:'deny'}})
 assert.ok(!catalog(true,g.id).some(x=>x.name==='read_atc_guide'))
 assert.throws(()=>tool(g.id,true,'read_atc_guide',{}),deny)
 const change=tool(g.id,true,'propose_tool_change',{tool:'wiki',mode:'default',reason:'Owner requested'})
 assert.throws(()=>tool(g.id,true,'read_atc_guide',{}),deny)
 allow(change)
 assert.ok(tool(g.id,true,'read_atc_guide',{}))
 const req=await tool(g.id,true,'request_tool',{tool:'backups',task_id:a.id})
 allow(req)
 assert.equal((await tool(g.id,true,'request_tool',{tool:'backups',task_id:a.id})).result.count,0)
 const pmfa=await call(a,'passwords')
 assert.equal(pmfa.status,'coordinator')
 assert.equal(relay(pmfa).status,'owner')
 allow(pmfa)
 const check=(await call(a,'passwords')).result
 assert.deepEqual(Object.keys(check).sort(),['agent_sign_in','available','locked'])
 assert.ok(check.locked && !check.agent_sign_in)
 S.goals=[{links:[{task_id:a.id}],title:'Requested goal',criteria:'Test',status:'active'}]
 const goal=await call(a,'goals')
 assert.equal(relay(goal).status,'owner')
 allow(goal)
 assert.equal((await call(a,'goals')).result.title,'Requested goal')
 ownerToolsAction({op:'rules',subject:p.id,modes:{tasks:'deny'}})
 await assert.rejects(call(a,'goals'),deny)
 ownerToolsAction({op:'rules',subject:p.id,modes:{tasks:'default'}})
 for(const op of ['settings','coordinator_rename','add_goal_member','assign_goal_task'])
   assert.ok(!catalog(true,g.id).some(x=>x.name===op))
 const stale=await call(a,'tasks')
 a.lead_id=h.id
 assert.throws(()=>relay(stale),deny)
 a.runs[0].ended_at=new Date().toISOString()
 assert.throws(()=>call(a,'tasks'),deny)
 assert.ok(toolsView().subjects.length===5)
 console.log('PASS existing scopes, owner approval, coordinator relay, profile/unit veto, wrong actor, timeouts, global vs task, revocation and stale runs')
}finally{rmSync(tmp,{recursive:true,force:true})}
