import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
const tmp=mkdtempSync(tmpdir()+'/atc-goals-')
process.env.ATC_DATA=tmp+'/state'
process.env.ATC_BACKUPS=tmp+'/backups'
const {S,id,clock}=await import('../coordinator/core.ts')
const {migrateTaskGoals,taskEvent}=await import('../coordinator/goals.ts')
const {tool,ownerFeed,removeTasks}=await import('../coordinator/tasks.ts')
const {migrateTools}=await import('../coordinator/access.ts')
const origin='https://atc.test', client_id=id('client'), coordinator_id=id('crd')
S.owner={origin}
S.clients=[{client_id,origin,name:'Team'}]
S.grants=[{id:coordinator_id,client_id,name:'Team',resource:origin+'/mcp',scope:'atc:write',expires:clock()+300000}]
const profile_id=id('prf'), device_id=id('dev')
S.profiles=[{id:profile_id,versions:[{version:'v1',name:'Test profile'}]}]
S.devices=[{id:device_id,name:'Desktop',approved:true,status:'offline',active:{[profile_id]:'v1'},outbox:[]}]
const access=migrateTools()
const owner=(name,args)=>tool('owner',true,name,args)
let browser
try {
  const fields={coordinator_id,device_id,profile_id,instructions:'Test',stage_only:true}
  const main=owner('create_task',{...fields,title:'Main',goal_title:'Release <test>'}).task
  const child=owner('create_subtask',{...fields,title:'Child',parent_task_id:main.id}).task
  assert.throws(()=>owner('create_subtask',{...fields,title:'Nested',parent_task_id:child.id}))
  assert.throws(()=>owner('create_goal',{task_id:main.id,title:'Duplicate'}))
  assert.equal(main.kind,'main')
  assert.equal(child.kind,'subtask')
  assert.equal(S.goals.length,2)
  const [g]=S.goals
  assert.equal(g.title,'Release <test>')
  S.goals.pop()
  main.kind='single'
  migrateTaskGoals()
  migrateTaskGoals()
  assert.equal(S.goals.length,2)
  assert.equal(main.kind,'main')
  assert.equal(S.goals[0],g)
  assert.equal(S.goals[1].title,'Child')
  assert.throws(()=>migrateTaskGoals({tasks:S.tasks,goals:[g,g]}))
  const view=()=>owner('get_task',{task_id:main.id})
  assert.equal(view().goal.total,1)
  child.status='complete_unverified'
  owner('mark_verified_complete',{task_id:child.id,person_confirmed:true})
  assert.equal(view().goal.verified,1)
  assert.equal(S.goals[1].status,'verified_complete')
  const read=()=>tool(coordinator_id,true,'get_goal',{goal_id:g.id})
  assert.equal(read().goal.title,g.title)
  main.lead_id=id('crd')
  assert.throws(read)
  main.lead_id=coordinator_id
  for(const toolName of ['goals','tasks']){
    access.blocks=[{tool:toolName,task_id:main.id}]
    assert.throws(read)
    assert.ok(!tool(coordinator_id,true,'search_goals',{}).goals.some(x=>x.id===g.id))
    if(toolName==='goals')assert.ok(!tool(coordinator_id,true,'get_task',{task_id:main.id}).goal)
  }
  access.blocks=[]
  main.progress.push({id:id('prg'),kind:'progress',body:'Worker evidence',created_at:new Date().toISOString()})
  taskEvent(main,'progress','system',{progress_id:main.progress[0].id})
  assert.equal(view().goal.reports,1)
  assert.equal(ownerFeed('search_tasks',{}).group_total,1)
  assert.throws(()=>owner('finish_goal',{goal_id:g.id,revision:g.revision,evidence:'Too early'}))
  console.log('PASS task creation, hierarchy, idempotent migration, restricted goals and progress')
  browser=await chromium.launch()
  for(const width of [360,1098]){
    const page=await browser.newPage({viewport:{width,height:780},colorScheme:width===360?'dark':'light'})
    page.setDefaultTimeout(4000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async route=>{
      const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
      if(['index.html','app.js','style.css'].includes(file))return route.fulfill({path:'coordinator/public/'+file})
      if(file!=='api')return route.abort()
      const {action,name,args,feed}=route.request().postDataJSON()
      const json=action==='status'?{authenticated:true}:action==='state'?
        {tasks:S.tasks,settings:S.settings,devices:[],profiles:[],notifications:[],coordinators:S.grants}:
        feed?ownerFeed(name,args):owner(name,args)
      return route.fulfill({json})
    })
    await page.goto(origin)
    const click=name=>page.getByRole('button',{name,exact:true}).click()
    const fits=async()=>assert.ok(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.task-goal,.task-card')].every(e=>e.scrollWidth<=e.clientWidth+1)))
    await page.getByText('1 matching main task').waitFor()
    await fits()
    await click('Open task')
    await page.getByText('1 of 1 subtasks verified',{exact:true}).last().waitFor()
    await fits()
    await click('View goal')
    await page.getByText('Worker evidence',{exact:false}).last().waitFor()
    await click('Edit goal')
    await page.locator('#prompt [name=title]').fill('Goal '+width)
    await click('Save goal')
    await click('Add progress')
    await page.locator('#prompt [name=note]').fill('Reviewed '+width)
    await click('Record')
    await click('Back to task')
    await page.locator('.task-goal').getByText('Goal '+width).waitFor()
    assert.match(await page.locator('.task-goal').innerText(),new RegExp('Reviewed '+width))
    await fits()
    assert.deepEqual(errors,[])
    await page.close()
  }
  main.status='complete_unverified'
  owner('finish_goal',{goal_id:g.id,revision:g.revision,evidence:'Accepted'})
  assert.throws(()=>tool(coordinator_id,true,'verify_goal',{goal_id:g.id,revision:g.revision}))
  owner('verify_goal',{goal_id:g.id,revision:g.revision})
  assert.equal(view().goal.status,'verified_complete')
  removeTasks([child.id,main.id])
  assert.equal(S.goals.length,0)
  console.log('PASS mobile and desktop goal edits, notes, verification and deletion')
} finally {
  await browser?.close()
  rmSync(tmp,{force:true,recursive:true})
}
