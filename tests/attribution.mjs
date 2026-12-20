import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const tmp = mkdtempSync(tmpdir() + '/atc-attribution-')
try {
  process.env.ATC_DATA = tmp + '/state'
  process.env.ATC_BACKUPS = tmp + '/backups'
  const { S, id, clock } = await import('../coordinator/core.ts')
  const { tool,ownerFeed,creatorNames,taskCoordinators } = await import('../coordinator/tasks.ts')
  const { migrateTools } = await import('../coordinator/access.ts')

  const origin = 'https://atc.test'
  const expires = clock() + 300000
  const client_id = id('client')
  const team = id('client')
  S.owner = { origin }
  S.clients = [
    { client_id, origin, kind: 'dynamic', expires },
    { client_id: team, origin, kind: 'manual', name: 'Team' },
  ]
  const grant = { client_id, name: 'chatgpt.com', resource: origin + '/mcp', scope: 'atc:write', expires }
  const first = { ...grant, id: 'crd_' + '1'.repeat(26) + 'abc123' }
  const second = { ...grant, id: 'crd_' + '2'.repeat(26) + 'def456' }
  const lead = { ...grant, id: id('crd'), client_id: team, name: 'Team' }
  S.grants = [first, lead]
  const profile_id = id('prf'), device_id = id('dev')
  S.profiles = [{ id: profile_id, versions: [{ version: 'v1', name: 'Test profile' }] }]
  S.devices = [{ id: device_id, name: 'Desktop', approved: true, status: 'offline', active: { [profile_id]: 'v1' }, outbox: [] }]
  migrateTools()

  const owner = (name, args) => tool('owner', true, name, args)
  const fields = { device_id, profile_id, instructions: 'Test', stage_only: true }
  function checkNames(task_id, creator, assigned) {
    const summary = owner('search_tasks', {}).tasks.find(t => t.id === task_id)
    assert.ok(summary, 'Missing task ' + task_id)
    const detail = owner('get_task', { task_id }).task
    for (const task of [summary, detail]) {
      assert.match(task.created_by_name, creator)
      if (assigned) assert.match(task.assigned_coordinator_name, assigned)
    }
  }

  const historical = tool(first.id, true, 'create_task', { ...fields, title: 'Original grant' }).task
  checkNames(historical.id, /^chatgpt\.com$/)
  first.revoked = true
  S.grants.push(second)
  migrateTools()
  S.settings.default_coordinator = lead.id
  const current = tool(second.id, true, 'create_task', { ...fields, title: 'New grant' }).task
  // Allow display punctuation around the six-digit grant suffix.
  const currentName = /^chatgpt\.com[^a-z0-9]+def456[^a-z0-9]*$/i
  checkNames(historical.id, /^chatgpt\.com[^a-z0-9]+abc123[^a-z0-9]*$/i)
  checkNames(current.id, currentName, currentName)

  const parent = owner('create_task', { ...fields, title: 'Default lead' }).task
  checkNames(parent.id, /^Owner$/, /^Team$/)
  S.settings.default_coordinator = second.id
  const child = owner('create_subtask', { ...fields, title: 'Inherited lead', parent_task_id: parent.id }).task
  checkNames(child.id, /^Owner$/, /^Team$/)

  const spoof = { ...fields, title: 'Spoofed creator' }
  const total = owner('search_tasks', {}).total
  assert.throws(() => tool(second.id, true, 'create_task', { ...spoof, created_by: 'owner' }))
  assert.throws(() => tool(second.id, true, 'create_task', { ...spoof, coordinator_id: lead.id }))
  assert.equal(owner('search_tasks', {}).total, total)
  owner('replace_lead',{task_id:historical.id,coordinator_id:second.id})
  checkNames(historical.id,/abc123$/,currentName)
  assert.equal(historical.created_by,first.id)
  assert.equal(owner('list_blockers',{}).blockers.find(x=>x.task_id===historical.id)?.assigned_coordinator, 'chatgpt.com · def456')
  S.settings.default_coordinator=first.id
  second.last_seen=new Date().toISOString()
  assert.equal(owner('create_task',{...fields,title:'Fallback'}).task.lead_id,second.id)
  assert.throws(()=>owner('create_task',{...fields,title:'Revoked',coordinator_id:first.id}))
  assert.throws(()=>owner('create_subtask',{...fields,title:'Nonmember',parent_task_id:parent.id,coordinator_id:second.id}))
  const {ownerToolsAction}=await import('../coordinator/access.ts')
  ownerToolsAction({op:'rules',subject:second.id,modes:{tasks:'deny'}})
  assert.equal(taskCoordinators()[0].id,lead.id)
  assert.throws(()=>owner('create_task',{...fields,title:'Denied',coordinator_id:second.id}))
  lead.scope='atc:read'
  assert.throws(()=>owner('create_task',{...fields,title:'No access'}),e=>e.code==='coordinator_required')
  lead.scope='atc:write'
  ownerToolsAction({op:'rules',subject:second.id,modes:{tasks:'default'}})
  S.settings.default_coordinator=lead.id
  const {chromium}=await import('playwright')
  const browser=await chromium.launch()
  try{
    for(const width of [360,1215]){
      const page=await browser.newPage({viewport:{width,height:688},colorScheme:width===360?'light':'dark'})
      page.setDefaultTimeout(4000)
      const errors=[]
      page.on('pageerror',e=>errors.push(e.message))
      await page.route('**/*',async route=>{
        const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
        if(['app.js','index.html','style.css'].includes(file))return route.fulfill({path:(process.env.TEST_ASSETS||'coordinator/public')+'/'+file})
        if(file!=='api')return route.abort()
        const {action,name,args,feed}=route.request().postDataJSON()
        const names=creatorNames(), identity=g=>({id:g.id,name:names.get(g.id)})
        const json=action==='status'?{authenticated:true}:action==='state'?{
          tasks:S.tasks,settings:S.settings,devices:S.devices,profiles:[{id:profile_id,name:'Test profile',devices:[]}],notifications:[],
          coordinators:S.grants.map(identity),task_coordinator_choices:taskCoordinators().map(identity)
        }:feed?ownerFeed(name,args):owner(name,args)
        return route.fulfill({json})
      })
      const click=label=>page.getByRole('button',{name:label,exact:true}).click()
      const coord=page.locator('#prompt [name=coordinator_id]')
      const fits=async()=>assert.ok(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.task-card')].every(e=>e.scrollWidth<=e.clientWidth+1)))
      await page.goto(origin)
      const card=page.locator('article.task-card').filter({hasText:'Original grant'})
      await card.getByText('Created by chatgpt.com · abc123',{exact:true}).waitFor()
      await card.getByText('Coordinator · chatgpt.com · def456',{exact:true}).waitFor()
      assert.doesNotMatch(await page.locator('#matches').innerText(),/Created by Unknown/)
      await fits()
      await card.getByRole('button',{name:'Open task'}).click()
      await page.locator('#dialog').getByText('Created by chatgpt.com · abc123',{exact:true}).waitFor()
      await click('Add subtask')
      assert.equal(await coord.inputValue(),second.id)
      assert.equal(await coord.locator('option').count(),1)
      await click('Close')
      await click('New task')
      assert.equal(await coord.inputValue(),lead.id)
      assert.equal(await coord.locator('option').count(),2)
      await page.locator('#prompt [name=title]').fill('Browser '+width)
      await page.locator('#prompt [name=instructions]').fill('Test')
      await page.locator('#prompt [name=device_id]').selectOption(device_id)
      await page.locator('#prompt [name=profile_id]').selectOption(profile_id)
      await page.locator('#prompt [name=stage_only]').check()
      await fits()
      await click('Create')
      const created=page.locator('article.task-card').filter({hasText:'Browser '+width})
      await created.getByText('Created by Owner',{exact:true}).waitFor()
      await created.getByText('Coordinator · Team',{exact:true}).waitFor()
      await fits()
      assert.deepEqual(errors,[])
      await page.close()
    }
  }finally{await browser.close()}
  console.log('PASS desktop and mobile attribution, reassignment, available choices, default selection and owner creation')
  console.log('PASS historical attribution, default and inherited leads, and creator spoof prevention')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
