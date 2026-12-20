const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')
async function run() {
  const {ownerWiki}=await import('../coordinator/operator-guide.ts')
  const browser=await chromium.launch()
  try {
    const page=await browser.newPage({viewport:{width:1098,height:688}})
    page.setDefaultTimeout(3000)
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>{
      const file=new URL(route.request().url()).pathname.slice(1)||'index.html'
      if(['index.html','app.js','style.css'].includes(file))
        return route.fulfill({path:path.join(__dirname,'../coordinator/public',file)})
      if(file!=='api')return route.abort()
      const {action,name}=route.request().postDataJSON()
      const json=action==='status'?{authenticated:true}:action==='state'?{
        notifications:[{important:true,read:false}],tasks:[{status:'waiting_for_answers'}],
        wiki:ownerWiki,profiles:[],devices:[],coordinators:[],settings:{timezone:'UTC'}
      }:name==='list_blockers'?{total:49,blockers:[]}:{
        tasks:[],metrics:[0,0,4,1],total:0
      }
      return route.fulfill({json})
    })
    await page.goto('http://localhost/')
    const nav=page.locator('#owner-menu'), toggle=page.locator('#menu-toggle')
    await page.getByText('0 matching tasks').waitFor()
    const sections=nav.locator('section')
    assert.equal(await sections.count(),2)
    assert.deepEqual(await sections.locator('h2').allTextContents(),['Tools','Owner settings'])
    const buttons=nav.locator('button[data-id]')
    assert.equal(await buttons.count(),15)
    assert.equal(await sections.first().locator('button[data-id]').count(),13)
    assert.equal(await sections.last().locator('button[data-id]').count(),2)
    const destinations=await buttons.evaluateAll(nodes=>nodes.map(button=>{
      const copy=button.cloneNode(true)
      copy.querySelectorAll('svg,.menu-count').forEach(el=>el.remove())
      return [button.dataset.id,copy.textContent.trim()]
    }))
    assert.deepEqual(destinations,[
      ['Tasks','Tasks'],['Dictionary','Dictionary'],['Activity','Activity'],['Wiki','Wiki'],
      ['Questions','Questions'],['Blockers','Blockers'],['Notifications','Notifications'],
      ['PasswordManager','PMFA'],['Devices','Devices'],['Profiles','WAP'],
      ['Coordinators','Coordinators'],['Backups','Backups'],['Instructions','Default Instructions'],
      ['Tools','Tool access'],['Settings','Settings']
    ])
    const counts=nav.locator('.menu-count:not(:empty)')
    assert.deepEqual(await counts.allTextContents(),['4','49','1'])
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      document.querySelector('nav').scrollWidth<=document.querySelector('nav').clientWidth))
    await fits()
    await toggle.click()
    assert.equal(await nav.isVisible(),false)
    await toggle.click()
    await nav.getByText('WAP',{exact:true}).click()
    await page.getByRole('heading',{level:1,name:'Worker Agent Profiles (WAP)',exact:true}).waitFor()
    assert.equal(await nav.locator('[aria-current]').getAttribute('data-id'),'Profiles')
    await page.setViewportSize({width:360,height:740})
    await nav.waitFor({state:'hidden'})
    await toggle.click()
    await nav.waitFor()
    await fits()
    await page.keyboard.press('Escape')
    await nav.waitFor({state:'hidden'})
    await toggle.click()
    await nav.getByRole('button',{name:'Close menu'}).click()
    await nav.waitFor({state:'hidden'})
    await toggle.click()
    await nav.getByRole('button',{name:'Tasks',exact:true}).click()
    await page.getByText('0 matching tasks').waitFor()
    await nav.waitFor({state:'hidden'})
    await page.setViewportSize({width:1098,height:688})
    await nav.waitFor()
    assert.equal(await nav.locator('[aria-current]').getAttribute('data-id'),'Tasks')
    await nav.locator('[data-id=Wiki]').click()
    const links=page.locator('.wiki-directory a')
    await links.first().waitFor()
    const home='https://github.com/tusx/agent-task-coordinator/wiki'
    assert.equal(await page.locator('.wiki-home').getAttribute('href'),home)
    const actual=await links.evaluateAll(rows=>rows.map(a=>[a.textContent,a.href]))
    for(const t of ownerWiki.topics){
      const slug=t.title.toLowerCase().replace(/[^a-z0-9 -]/g,'').replace(/ +/g,'-')
      assert.equal(new Map(actual).get(t.title),home+'/ATC-Guide#'+slug)
    }
    assert.equal(actual.length,ownerWiki.topics.length)
    assert.ok(await page.locator('.workspace-page a').evaluateAll(rows=>rows.every(a=>
      a.target==='_blank' && a.relList.contains('noopener') && a.relList.contains('noreferrer'))))
    await page.emulateMedia({colorScheme:'dark'})
    if(process.env.ATC_WIKI_PREVIEW) await page.screenshot({path:process.env.ATC_WIKI_PREVIEW,
      clip:{x:216,y:64,width:882,height:624},type:'jpeg',quality:75})
    await links.first().focus()
    await page.keyboard.press('Tab')
    assert.ok(await links.nth(1).evaluate(a=>a.matches(':focus-visible')))
    for(const width of [1280,1098,912,768,681,390,320]){
      await page.setViewportSize({width,height:740})
      await nav.waitFor({state:width<=900?'hidden':'visible'})
      await page.emulateMedia({colorScheme:width<=390 || width===912?'light':'dark'})
      await fits()
      assert.ok(await links.evaluateAll(rows=>rows.every(a=>a.offsetHeight>=44 && a.scrollWidth<=a.clientWidth+1)))
      const columns=await page.locator('.wiki-directory').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)
      assert.equal(columns,width>680?2:1)
    }
    await page.locator('.wiki-tools summary').click()
    await fits()
    await page.locator('.wiki-tools [data-cmd=page-local]').last().click()
    const ref=page.locator('.wiki-tools [data-cmd=wiki-topic]').first()
    await ref.waitFor()
    const id=await ref.getAttribute('data-id')
    await ref.click()
    await page.locator('.panel[id="wiki-'+id+'"]').waitFor()
    await fits()
    await page.getByRole('button',{name:'All Wiki topics'}).click()
    await links.first().waitFor()
    assert.deepEqual(errors,[])
    console.log('PASS Wiki destinations, keyboard access, mobile layout, tool pagination and return navigation')
    console.log('PASS 15 destinations in two sections, live counts, desktop collapse, navigation, mobile drawer, Escape, close, resizing')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
