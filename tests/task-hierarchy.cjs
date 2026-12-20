const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')

const task = (id, title, parent_task_id = null) => ({
  id, title, parent_task_id, status: 'queued', kind: 'work', priority: 1,
  runs: [], batches: [], progress: [],
})
const tasks = [
  task('first', 'First child', 'main'),
  task('main', 'Parent <example>'),
  task('solo', 'Standalone'),
  task('second', 'Second ' + 'x'.repeat(120), 'main'),
]

async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  page.setDefaultTimeout(4000)
  await page.route('**/*', route => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    if (['index.html', 'app.js', 'style.css'].includes(file))
      return route.fulfill({ path: path.join(__dirname, '../coordinator/public', file) })
    if (file !== 'api') return route.abort()
    const { action, name, args } = route.request().postDataJSON()
    if (action === 'status') return route.fulfill({ json: { authenticated: true } })
    if (name === 'list_blockers') return route.fulfill({json:{blockers:[],total:0}})
    if (action === 'state') return route.fulfill({ json: {
      tasks, notifications: [], devices: [], profiles: [], coordinators: [], settings: { timezone: 'UTC' },
    } })
    if (name === 'search_tasks') return route.fulfill({ json: {
      server_now: Date.now(),
      tasks: args.cursor ? [task('other', 'Other child', 'absent')] :
        tasks.filter(t => t.title.includes(args.text || '')),
      next_cursor: args.cursor || args.text ? null : '20',
    } })
    if (name === 'get_task') return route.fulfill({ json: {
      task: tasks.find(t => t.id === args.task_id),
      subtasks: tasks.filter(t => t.parent_task_id === args.task_id),
    } })
    throw Error('Unexpected request ' + action)
  })
  tasks[1].worker_time = {elapsed: 340502,activeStarts:[]}
  tasks[0].worker_time = {elapsed: 1500,activeStarts:[]}
  await page.goto('http://localhost/')
  const list = page.locator('#matches')
  const ids = scope => scope.locator('input[name=delete]').evaluateAll(nodes => nodes.map(n => n.value))
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('dialog[open], article, .subtasks')].every(el => el.scrollWidth <= el.clientWidth)))
  await list.getByText('Subtasks · 2').waitFor()
  assert.deepEqual(await ids(list), ['main', 'first', 'second', 'solo'])
  assert.deepEqual(await ids(list.locator('.subtasks')), ['first', 'second'])
  assert.deepEqual(await list.locator('.task-type').allTextContents(), ['Main task', 'Main task'])
  await fits()
  await list.locator('input[value=first]').check()
  assert.deepEqual(await list.locator('input:checked').evaluateAll(nodes => nodes.map(n => n.value)), ['first'])
  const preview = list.locator('.preview')
  const titles = () => preview.locator('.subtask-title:visible').allTextContents()
  tasks.push({ ...task('third','Live child','main'), last_progress: Date.now() })
  await preview.getByText('View 1 more').waitFor({timeout:9000})
  assert.deepEqual(await titles(), ['Live child','First child'])
  await preview.locator('summary').click()
  assert.equal((await titles()).length, 3)
  await page.getByLabel('Search').fill('unfinished filter')
  tasks[3].updated_at = new Date(Date.now()+1000).toISOString()
  tasks[3].status = 'running'
  tasks[3].worker_time = {elapsed: 16000,activeStarts:[Date.now()-5000]}
  await preview.getByText('running').waitFor({timeout:9000})
  assert.equal((await titles())[0], tasks[3].title)
  const timer = preview.locator('.ticking strong')
  const v = await timer.innerText()
  await page.waitForFunction(text => document.querySelector('.ticking strong').textContent !== text,v)
  assert.ok((await timer.innerText()) > v)
  assert.equal(await list.locator('article .worker-time strong').innerText(),'00:05:40')
  assert.equal((await titles()).length, 3)
  assert.equal(await page.getByLabel('Search').inputValue(),'unfinished filter')
  assert.equal(await list.locator('input[value=first]').isChecked(),true)
  await list.locator('input[value=first]').uncheck()
  await preview.getByText('Show less').click()
  assert.equal((await titles()).length,2)
  await fits()
  tasks.pop()
  delete tasks[3].updated_at
  delete tasks[3].worker_time
  tasks[3].status = 'queued'
  await list.getByRole('button', {name:'Next',exact:true}).click()
  await list.getByText('Main task · absent').waitFor()
  assert.deepEqual(await ids(list), ['other'])
  await page.getByLabel('Search').fill('First')
  await page.getByText('Apply', { exact: true }).click()
  const parent = list.getByText('Main task · Parent <example>')
  await parent.waitFor()
  assert.deepEqual(await ids(list), ['first'])
  await parent.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Subtasks · 2').waitFor()
  assert.deepEqual(await dialog.locator('.subtasks .tag').allTextContents(), ['queued', 'queued'])
  await fits()
  await dialog.getByText('First child').press('Enter')
  await dialog.locator('h2').getByText('First child').waitFor()
  await dialog.locator('.parent-link').click()
  await dialog.getByText('Subtasks · 2').waitFor()
  await page.keyboard.press('Escape')
  await page.getByLabel('Search').fill('no results')
  await page.getByText('Apply', { exact: true }).click()
  await list.getByText(/No matching tasks/).waitFor()
  await page.close()
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  try {
    for (const width of [1280, 360]) await check(browser, width)
    console.log('Task hierarchy passed at desktop and mobile widths')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
