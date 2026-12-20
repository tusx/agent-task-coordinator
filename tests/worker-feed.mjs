import {S} from '../coordinator/core.ts'
import {ownerFeed} from '../coordinator/tasks.ts'
import assert from 'node:assert/strict'
const date=(ms)=>new Date(ms).toISOString()
const task=(id,ms)=>({id,title:id,status:'paused',created_by:'owner',created_at:date(ms),updated_at:date(ms),runs:[],batches:[],progress:[]})
const a=task('parent',1000), b=task('child',1500), c=task('old',2000)
b.parent_task_id=a.id
S.tasks=[a,b,c,...Array.from({length:24},(_,i)=>task('recent'+i,100000+i))]
const feed=(q={})=>ownerFeed('search_tasks',{limit:20,...q})
assert.equal(feed().tasks[0].id,'recent23')
const finished={state:'parked',began:true,started_at:date(1500),observed_started_ms:2000,ended_at:date(5000)}
const live={state:'running',began:true,started_at:date(8000),observed_started_ms:9000}
b.runs=[finished,live]
b.status='running'
let rows=feed().tasks
assert.deepEqual(rows.slice(0,2).map(t=>t.id),['child','parent'])
assert.deepEqual(rows[0].worker_time.activeStarts,[9000])
assert.equal(rows[0].worker_time.elapsed,3000)
assert.equal(feed({status:'running'}).tasks[0].id,'child')
c.runs=[{...live,observed_started_ms:11000}]
c.status='running'
assert.equal(feed().tasks[0].id,'old')
b.last_progress=12000
assert.equal(feed().tasks[0].id,'child')
b.status='waiting_for_answers'
live.ended_at=date(15000)
live.state='parked'
assert.equal(feed().tasks[0].id,'old')
const parked=feed({status:'waiting_for_answers'}).tasks[0]
assert.deepEqual(parked.worker_time.activeStarts,[])
assert.equal(parked.worker_time.elapsed,9000)
assert.equal(parked.worker_time.estimated,false)
assert.ok(!('runs' in parked))
delete finished.observed_started_ms
assert.equal(feed({status:'waiting_for_answers'}).tasks[0].worker_time.estimated,true)
console.log('PASS ordering across pages, filters, latest running child, competing tasks, retry gaps, older estimates and parked timer')

const audit=(action,actor,target,summary='')=>({action,actor,target,summary,created_at:date(1000)})
const deviceId='dev_'+'a'.repeat(32)
S.devices=[{id:deviceId,name:'Desktop'}]
S.grants=[{id:'coordinator',name:'Team lead'}]
S.activity=[
  audit('tool','owner',''),audit('get_task','coordinator','parent'),
  audit('worker_event',deviceId,'run','Progress reported'),audit('tool','owner',''),
  audit('offline',deviceId,''),audit('unknown_action','owner','missing'),
]
a.runs=[{id:'run'}]
a.title='Example task'
const raw=JSON.stringify(S.activity)
const events=(q={})=>ownerFeed('search_activity',{limit:2,...q})
const first=events()
assert.equal(first.total,4)
assert.equal(first.next_cursor,'2')
assert.deepEqual(first.activity.map(x=>x.actor_name),['Team lead','Desktop'])
assert.deepEqual(first.activity.map(x=>x.subject),['Example task','Example task'])
assert.equal(first.activity[1].task_id,'parent')
assert.equal(first.activity[1].summary,'Progress reported')
const last=events({cursor:first.next_cursor})
assert.equal(last.next_cursor,null)
assert.deepEqual(last.activity.map(x=>x.headline),['Device went offline','Unknown action'])
assert.equal(last.activity[1].task_id,undefined)
assert.equal(events({text:'example task',status:'paused'}).total,2)
assert.equal(events({text:'team lead'}).total,1)
assert.equal(events({text:'went offline'}).total,1)
assert.equal(events({text:'Desktop',device_id:deviceId}).total,2)
assert.equal(JSON.stringify(S.activity),raw)
console.log('PASS owner activity context, names, run lookup, search, pagination and unmodified history')
