const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const path=require('node:path')
const task={id:'t',title:'ATC: Shared Dictionary for task goals',status:'waiting_for_answers',
  updated_at:new Date(Date.now()-3600000).toISOString(),kind:'single',priority:0,work_type:'Implementation',
  skill_tags:['ATC','Task context','Access control'],created_by_name:'Coordinator',
  worker_time:{elapsed:340000,activeStarts:[]},runs:[],batches:[],progress:[]}
const profile={id:'p',name:'Codex',version:'v_'+ 'f'.repeat(65),kind:'official_codex',devices:[]}
const state={tasks:[task],notifications:[],goals:[],backups:[],coordinators:[],profiles:[profile,{...profile,id:'p2',name:'A much longer profile name that wraps across multiple lines'}],devices:[],settings:{timezone:'UTC'}}
async function test(){
 const browser=await chromium.launch()
 try{
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844},colorScheme:'dark'})
  page.setDefaultTimeout(3500)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  let applied
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
    if(['app.js','style.css','index.html'].includes(file))return route.fulfill({path:path.join(__dirname,'../coordinator/public',file)})
    if(file!=='api')return route.abort()
    const {action,name,args}=route.request().postDataJSON()
    if(name==='search_tasks') applied=args
    const json=action==='status'?{authenticated:true}:action==='state'?state:
      name==='search_activity'?{total:2,activity:[
        {action:'worker_event',actor_name:'Device <test>',subject:task.title,task_id:task.id,created_at:task.updated_at,
         headline:'Received a worker update',summary:'Progress reported <img src=x>'},
        {action:'online',actor_name:'Desktop',headline:'Device came online',created_at:task.updated_at}
      ]}:name==='get_task'?{task,subtasks:[]}:name==='list_blockers'?{blockers:[],total:0}:
      {tasks:[task],total:1,metrics:[0,0,1,1],group_count:1,activity:[],entries:[]}
    return route.fulfill({json})
  })
  const fits=async label=>{
    const issues=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('main, article,#filters, #dialog[open],.metrics,.task-status,fieldset,.panel,.grid,nav')].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>[el.id||el.tagName,el.clientWidth,el.scrollWidth]))
    assert.deepEqual(issues,[],label+' '+JSON.stringify(issues))
  }
  const aligned=async (selector,count,label)=>{
    const rects=await page.locator(selector).evaluateAll(nodes=>nodes.map(node=>{
      const {top,bottom}=node.getBoundingClientRect()
      return [top,bottom]
    }))
    assert.equal(rects.length,count,label)
    assert.ok(rects.every(r=>r.every((n,i)=>Math.abs(n-rects[0][i])<=1)),label+' '+JSON.stringify(rects))
  }
  await page.goto('http://localhost/')
  await page.getByText('00:05:40').waitFor()
  if (process.env.ATC_PREVIEW) await page.screenshot({path:process.env.ATC_PREVIEW,type:'jpeg',quality:70})
  for(const [width,height] of [[320,568],[390,844],[430,932],[667,375],[768,1024],[912,1368],[1024,768],[1098,688],[1280,800]]){
    await page.setViewportSize({width,height})
    await page.locator('#owner-menu').waitFor({state:width<=900?'hidden':'visible'})
    await fits('feed '+width)
    if(width>680){
      await aligned('.feed-search input, #filter-fields select',2,'Task fields '+width)
      await aligned('#filter-fields summary, #filters [data-cmd=filters], #filters button[type=submit], #filters [data-cmd=reset]',4,'Task actions '+width)
      await page.locator('#filter-fields summary').click()
      await page.locator('#filters [data-cmd=filters]').click()
      await fits('expanded filters '+width)
      await page.locator('#filter-fields summary').click()
      await page.locator('#filters [data-cmd=filters]').click()
    }
    if(width<=680){
      await page.locator('#filter-toggle').tap()
      await page.locator('select[name=status]').selectOption('waiting_for_answers')
      await page.locator('#filters [data-cmd=filters]').tap()
      await fits('filters '+width)
      await page.getByRole('button',{name:'Apply',exact:true}).tap()
      await page.getByRole('button',{name:'Filters (1)',exact:true}).waitFor()
      assert.equal(applied.status,'waiting_for_answers')
      await page.locator('#filter-toggle').tap()
      await page.getByRole('button',{name:'Reset',exact:true}).tap()
      await page.getByRole('button',{name:'Filters',exact:true}).waitFor()
      await page.getByText('00:05:40').waitFor()
      assert.equal(applied.status,undefined)
    }
    await page.getByRole('button',{name:'New task',exact:true}).tap()
    await page.locator('#dialog[open]').waitFor()
    await fits('new task '+width)
    await page.locator('#dialog input[name=priority]').scrollIntoViewIfNeeded()
    await page.locator('#close').tap()
    await page.locator('#dialog').waitFor({state:'hidden'})
  }
  await page.setViewportSize({width:360,height:740})
  await page.emulateMedia({colorScheme:'light'})
  for(const name of ['Profiles','Settings','Activity','Tasks']){
    await page.locator('#menu-toggle').tap()
    await page.locator('nav [data-id="'+name+'"]').tap()
    await page.getByRole('heading',{level:1,name:name==='Profiles'?'Worker Agent Profiles (WAP)':name,exact:true}).waitFor()
    if(name==='Activity'){
      await page.getByText('2 matching events').waitFor()
      const cards=page.locator('.activity-card')
      assert.equal(await cards.count(),2)
      assert.equal(await cards.first().locator('h3').innerText(),'Received a worker update')
      assert.equal(await cards.first().locator('p').innerText(),task.title)
      assert.equal(await cards.first().locator('small').innerText(),'Progress reported <img src=x>')
      assert.equal(await cards.locator('img').count(),0)
      assert.equal(await cards.locator('button').count(),1)
      assert.equal(await cards.locator('button').getAttribute('data-id'),task.id)
      assert.equal(await cards.last().locator('p').count(),0)
    }
    await fits(name)
    if(name==='Profiles'){
      for(const width of [320,390,680,681,768,912,1098,1280]){
        await page.setViewportSize({width,height:740})
        await page.locator('#owner-menu').waitFor({state:width<=900?'hidden':'visible'})
        await fits(name+' '+width)
        if(width>=1098){
          await aligned('.grid article > .card-body > .row',2,'Profile tags '+width)
          await aligned('.grid article > .card-actions',2,'Profile actions '+width)
        }
      }
      await page.setViewportSize({width:360,height:740})
      await page.locator('#owner-menu').waitFor({state:'hidden'})
    }
  }
  assert.deepEqual(errors,[])
  console.log('PASS touch navigation, applied filters/reset, scrollable forms, light/dark, toolbar and card alignment across phone/tablet/desktop sizes')
 }finally{await browser.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1})