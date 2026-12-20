const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const path=require('node:path')
const subject=(id,type)=>({id,name:'Test '+type,type,active:true})
const subjects=[subject('c','coordinator'),subject('dev','device'),subject('unit:dev','unit'),subject('pr','profile')]
const tools={registry:{tasks:'Tasks',settings:'ATC settings',browser:'CamoFox',passwords:'PasswordManager'},
  subjects, rules:Object.fromEntries(subjects.map(x=>[x.id,{modes:{}}])),
  grants:[],blocks:[],integrations:{browser:true,passwords:true},
  requests:[{id:'test',tool:'settings',device:'dev',profile:'pr',lead:'c',stage:'owner',task_id:'t',created_at:new Date().toISOString(),reason:'<img src=x>'}]}
const state={tools,devices:[],profiles:[],coordinators:[],notifications:[],settings:{},tasks:[{id:'t',title:'Sample task'}]}
async function test(){
 const browser=await chromium.launch()
 try{
  const page=await browser.newPage({viewport:{width:1098,height:688},colorScheme:'dark'})
  const errors=[],calls=[]
  page.setDefaultTimeout(3500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
    if(['app.js','style.css','index.html'].includes(file))return route.fulfill({path:path.join(__dirname,'../coordinator/public',file)})
    if(file!=='api')return route.abort()
    const b=route.request().postDataJSON()
    if(b.action==='tools_manage')calls.push(b)
    const json=b.action==='status'?{authenticated:true}:b.action==='state'?state:
       b.action==='tool_inbox'?{requests:tools.requests}:b.action==='tools_manage'?{databases:[]}:
       b.name==='list_blockers'?{total:0,blockers:[]}:{tasks:[],total:0}
    return route.fulfill({json})
  })
  const fits=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.tool-content,dialog[open],.permission-list,article,nav,.tool-tabs')].filter(x=>x.clientWidth && x.scrollWidth>x.clientWidth+1).map(x=>x.className)),[])
  const pane=name=>page.locator('[data-cmd=access-pane][data-id='+name+']').click()
  const submit=async()=>{
    await page.locator('[name=otp]').fill('123456')
    await page.locator('#prompt button[type=submit]').click()
    await page.locator('#dialog').waitFor({state:'hidden'})
  }
  await page.goto('http://localhost/')
  await page.locator('nav [data-id=Tools]').click()
  await page.locator('.tool-content').waitFor()
  if(process.env.PREVIEW)await page.screenshot({path:process.env.PREVIEW,type:'jpeg',quality:60})
  for(const width of [1098,912,680,390,320]){
    await page.setViewportSize({width,height:700})
    await page.locator('nav').waitFor({state:width<=900?'hidden':'visible'})
    for(const p of ['Integrations','Requests','Rules','Permissions']){
      await pane(p)
      await fits()
    }
    await page.getByText('Service permissions',{exact:true}).click()
    await fits()
    await page.locator('#close').click()
  }
  await page.getByText('Service permissions',{exact:true}).click()
  await page.locator('[name=browser]').selectOption('deny')
  await submit()
  assert.equal(calls.at(-1).subject,'unit:dev')
  assert.equal(calls.at(-1).modes.browser,'deny')
  await pane('Requests')
  assert.equal(await page.locator('.tool-content img').count(),0)
  await page.getByText('Review',{exact:true}).click()
  await page.locator('[name=scope]').selectOption('global')
  await page.locator('[name=minutes]').fill('15')
  await submit()
  assert.equal(calls.at(-1).minutes,15)
  assert.equal(calls.at(-1).scope,'global')
  await pane('Rules')
  await page.locator('[data-cmd=access-block]').click()
  await submit()
  assert.equal(calls.at(-1).task_id,'t')
  assert.equal(calls.at(-1).op,'block')
  assert.deepEqual(errors,[])
  console.log('PASS owner Tools approval, mobile/desktop widths, service permission editing, timed scope, task restrictions and HTML escaping')
 }finally{await browser.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1})
