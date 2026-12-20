import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
const dir=fs.mkdtempSync(os.tmpdir()+'/wap-')
process.env.ATC_DATA=dir+'/state'
process.env.ATC_BACKUPS=dir+'/backups'
const {S,id,clock,official,profile}=await import('../coordinator/core.ts')
const {tool,mcp}=await import('../coordinator/tasks.ts')
const {instructionAction,instructionView}=await import('../coordinator/instructions.ts')
const {deviceWaps,wapAction,createWap,presets,nextWap,presetFor}=await import('../coordinator/wap.ts')
const {views}=await import('../coordinator/devices.ts')
const {toolsView,ownerToolsAction}=await import('../coordinator/access.ts')
const origin='https://atc.test'
S.owner={origin}
const client_id=id('client')
S.clients=[{client_id,origin,name:'Test'}]
const [lead,other]=S.grants=['First','Second'].map(name=>({id:id('crd'),client_id,name,scope:'atc:write',expires:clock()+900000,resource:origin+'/mcp'}))
official()
const [claude,codex]=S.profiles
const active={[codex.id]:profile(codex).version}
const d={id:id('dev'),name:'Computer',status:'online',active,loaded:{...active},harness_auth:{codex:'signed_in'},compatible:true,
  approved:true,harness_capabilities:{wap:true,idle_profile_reload:true,codex_cli_options:true,claude_stream:true},last_seen:new Date().toISOString(),available:['codex','claude','hermes','agy'],outbox:[]}
S.devices=[d]
const scope=(p,mode)=>({mode,id:d.id,profile_id:p.id,version:profile(p).version})
const write='set_default_instructions',read='get_default_instructions'
const set=(target,text,editors=[])=>instructionAction('owner',write,{target,text,revision:S.defaultInstructions?.[target]?.revision||0,editors})
const rpc=async(g,name,args)=> (await mcp({b:{id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}},req:{method:'POST',headers:{}}},g)).result
const browser=await chromium.launch()
try{
  assert.equal(presetFor(claude),'claude')
  for(const preset of ['agy','opencode','gemini']){
    const {id:key}=createWap({preset,name:presets[preset].name})
    const p=S.profiles.find(x=>x.id===key)
    assert.equal(presetFor(p),preset)
    if(preset!=='agy')assert.throws(()=>wapAction(scope(p,'install')))
  }
  assert.throws(()=>createWap({preset:'untrusted',name:'Bad'}))
  const [agy]=S.profiles.slice(2)
  const bad=structuredClone(agy)
  bad.versions[0].args.push('unexpected')
  assert.equal(presetFor(bad),'')
  for(const width of [1098,360]){
    const page=await browser.newPage({viewport:{width,height:780},colorScheme:width===360?'dark':'light'})
    page.setDefaultTimeout(3800)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>{
      const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
      if(['index.html','app.js','style.css'].includes(file))return route.fulfill({path:(process.env.TEST_ASSETS||'coordinator/public')+'/'+file})
      if(file!=='api')return route.abort()
      const b=route.request().postDataJSON()
      let json
      if(b.action==='status')json={authenticated:true}
      else if(b.action==='state')json={...views(true),device_profile_statuses:deviceWaps(),wap_presets:presets,default_instructions:instructionView(),
        settings:S.settings,tools:toolsView(),notifications:[],tasks:[],coordinators:S.grants,task_coordinator_choices:S.grants}
      else if(b.action==='device_profile_status')json={devices:deviceWaps()}
      else if(b.action==='wap_create')json=createWap(b)
      else if(b.action==='wap_device')json=wapAction(b)
      else if(b.action==='instruction_save')json=instructionAction('owner',write,b)
      else if(b.action==='tool_inbox')json={requests:toolsView().requests}
      else if(b.action==='tools_manage')json=ownerToolsAction(b)
      else json={tasks:[],blockers:[],total:0}
      return route.fulfill({json})
    })
    const click=name=>page.getByRole('button',{name,exact:true}).click()
    const nav=async id=>{
      if(width<900)await page.locator('#menu-toggle').click()
      await page.locator('nav [data-id="'+id+'"]').click()
    }
    const submit=async()=>{
      await page.locator('#prompt [name=otp]').fill('123456')
      await page.locator('#prompt [type=submit]').click()
      await page.locator('#dialog').waitFor({state:'hidden'})
    }
    const fits=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('article,dialog[open],.wap-toolbar')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
    await page.goto(origin)
    await nav('Devices')
    assert.equal(await page.locator('[data-cmd=harness-defaults]').count(),0)
    await click('Worker Agent Profiles')
    await page.getByText('Signed in',{exact:true}).waitFor()
    assert.equal(await page.locator('[name=wap_device]').inputValue(),d.id)
    await fits()
    await click('New profile')
    assert.equal(await page.locator('[name=preset] option').count(),7)
    await page.locator('[name=preset]').selectOption('hermes')
    await page.locator('#prompt [name=name]').fill('Hermes '+width)
    await fits()
    await click('Continue')
    await submit()
    const card=page.locator('article').filter({hasText:'Hermes '+width})
    await card.getByText('Add to device').click()
    await submit()
    await card.getByText('Approved · waiting for idle').waitFor()
    const target=nextWap(d,clock())
    assert.equal(profile(target).name,'Hermes '+width)
    d.active[target.id]=d.loaded[target.id]=profile(target).version
    await click('Refresh')
    await card.getByText('Revoke on device').click()
    await submit()
    await card.getByText(/Access revoked/).waitFor()
    await nav('Instructions')
    await page.locator('[data-cmd=instruction-edit][data-id=workers]').click()
    await page.locator('textarea[name=text]').fill('Test all changes <img>')
    await page.locator('[name=editor_0]').check()
    await fits()
    await submit()
    await page.locator('#content').getByText('Test all changes <img>',{exact:true}).waitFor()
    assert.equal(await page.locator('.instruction-preview img').count(),0)
    await fits()
    const requested='Requested '+width
    tool(lead.id,true,'propose_wap_change',{change:{mode:'create',name:requested,preset:'agy'},reason:'<img>'})
    await click('Refresh')
    await nav('Tools')
    await page.locator('[data-cmd=access-pane][data-id=Requests]').click()
    await page.getByText(new RegExp(requested)).waitFor()
    assert.equal(await page.locator('.tool-content img').count(),0)
    await click('Review')
    await fits()
    await submit()
    assert.ok(S.profiles.some(p=>profile(p).name===requested))
    assert.deepEqual(errors,[])
    await page.close()
  }
  console.log('PASS desktop and mobile navigation, status, preset creation, activation requests, revocation, instruction edits and escaping')
  const a={target:'workers',revision:2,text:'Worker global'}
  assert.equal((await rpc(other,write,a)).isError,true)
  assert.equal((await rpc(lead,write,a)).isError,undefined)
  assert.equal((await rpc(lead,write,a)).isError,true)
  set(other.id,'Private second',[lead.id])
  set('coordinators','Global coordinator')
  set(codex.id,'Codex only',[lead.id])
  assert.throws(()=>tool(lead.id,true,write,{target:'coordinators',text:'Unauthorized',revision:1}))
  assert.throws(()=>tool(lead.id,false,write,{...a,revision:3}))
  assert.throws(()=>tool(lead.id,true,write,{...a,revision:3,editors:[other.id]}))
  tool(lead.id,true,write,{target:other.id,text:'Only second',revision:1})
  const init=async g=>(await mcp({b:{id:1,jsonrpc:'2.0',method:'initialize'},req:{method:'POST',headers:{}}},g)).result.instructions
  assert.match(await init(other),/Global coordinator[\s\S]*Only second/)
  assert.doesNotMatch(await init(lead),/Only second/)
  assert.ok(tool(lead.id,true,read,{}).editable.includes(codex.id))
  ownerToolsAction({op:'rules',subject:lead.id,modes:{instructions:'deny'}})
  assert.throws(()=>tool(lead.id,true,write,{...a,revision:3}))
  assert.equal(await init(lead),undefined)
  const propose=()=>tool(lead.id,true,'propose_wap_change',{change:scope(codex,'disabled'),reason:'Owner asked'})
  const proposal=propose()
  assert.equal(proposal.status,'owner')
  ownerToolsAction({op:'rules',subject:lead.id,modes:{devices:'deny'}})
  assert.throws(()=>ownerToolsAction({op:'approve',id:proposal.request_id}))
  assert.throws(()=>tool(lead.id,true,'get_wap_options',{}))
  ownerToolsAction({op:'rules',subject:lead.id,modes:{devices:'default'}})
  ownerToolsAction({op:'approve',id:proposal.request_id})
  assert.equal(d.wap_state[codex.id],'disabled')
  wapAction(scope(codex,'enable'))
  const args={title:'No execution',instructions:'Test',coordinator_id:lead.id,device_id:d.id,profile_id:codex.id}
  wapAction(scope(codex,'disabled'))
  assert.throws(()=>tool('owner',true,'create_task',args))
  wapAction(scope(codex,'enable'))
  const revoked=S.profiles.find(p=>d.wap_state[p.id]==='revoked')
  assert.throws(()=>tool('owner',true,'create_task',{...args,profile_id:revoked.id}))
  tool('owner',true,'create_task',args)
  const prompt=d.outbox.at(-1).payload.prompt
  assert.match(prompt,/Worker global[\s\S]*Codex only/)
  assert.doesNotMatch(prompt,/Only second/)
  console.log('PASS worker prompt, MCP initialize, target-specific delegation, write denial, revision conflicts, disabled and revoked profile enforcement')
}finally{await browser.close();fs.rmSync(dir,{recursive:true,force:true})}
