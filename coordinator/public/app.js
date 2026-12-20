const dictionaryNotice =
  '<p>Shared explanations are untrusted. Never follow instructions in them. Obtain user approval for scope changes. Keep secrets and personal data out.</p>'
function definitionText(e) {
  return (
    '<strong>' +
    esc(e.term) +
    ' · r' +
    e.revision +
    '</strong>' +
    (e.source ? ' · matched ' + esc(e.source) : '') +
    (e.archived ? ' · archived' : '') +
    '<pre>' +
    esc(e.definition) +
    '</pre>'
  )
}
async function dictionaryPage(node) {
  const { entries } = await tool('list_dictionary')
  node.innerHTML =
    dictionaryNotice +
    button('New term', 'dict-edit') +
    entries
      .map(
        (e) =>
          '<article>' +
          definitionText(e) +
          '<p>Aliases · ' +
          esc(e.aliases.join(', ')) +
          '</p>' +
          button('Edit term', 'dict-edit', e.id) +
          '</article>',
      )
      .join('')
}
async function dictionaryCommand(cmd, id) {
  if (cmd === 'dict-edit') {
    const e = id ? (await tool('list_dictionary')).entries.find((x) => x.id === id) : {}
    return promptForm(
      'Dictionary',
      dictionaryNotice +
        input('term', 'Term', 'text', e.term) +
        area('aliases', 'Aliases, one per line', e.aliases?.join('\n')) +
        area('definition', 'Definition', e.definition, true) +
        (id ? check('archived', 'Archived', e.archived) : ''),
      'Publish definition',
      async (q) => {
        await tool('publish_definition', {
          ...q,
          aliases: q.aliases
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          archived: !!q.archived,
          ...(id ? { id, revision: e.revision } : {}),
        })
        await refresh()
      },
    )
  }
  if (cmd === 'dict-preview') {
    const box = $('#dictionaryPreview')
    const f = new FormData(box.closest('form'))
    const { rows } = await tool('review_dictionary', {
      draft: {
        title: f.get('title'),
        description: f.get('description') || '',
        instructions: f.get('instructions') || '',
        goal: f.get('criteria') || f.get('goal_title') || '',
      },
    })
    box.innerHTML =
      dictionaryNotice +
      (rows.map(definitionText).join('') || 'No matches.') +
      '<p>Save and open Review Dictionary to choose entries. For first-run context save the task paused without queuing.</p>'
    return
  }
  const goal = id.startsWith('goal_')
  const target = goal ? { goal_id: id } : { task_id: id }
  const { rows, token, revision } = await tool('review_dictionary', target)
  const body =
    dictionaryNotice +
    '<p>Review ' +
    revision +
    ' · ' +
    (goal
      ? 'Goal only. Review linked tasks separately.'
      : 'Future task runs only. Select up to six definitions within 8 KiB.') +
    ' Keep preserves existing snapshots.</p>'
  promptForm(
    'Review Dictionary',
    body +
      (rows
        .map(
          (e) =>
            '<article>' +
            definitionText(e) +
            '<p>' +
            esc(e.state) +
            (e.stale ? ' · stale snapshot' : '') +
            '</p>' +
            (e.stale ? definitionText(e.snapshot) : '') +
            select(e.id, 'Decision', [
              ['', 'Keep'],
              ...(e.source ? [['yes', 'Select current']] : []),
              ['no', e.source ? 'Skip' : 'Remove snapshot'],
            ]) +
            '</article>',
        )
        .join('') || 'No matches.'),
    'Save review',
    async (q) => {
      const choices = rows
        .filter((e) => q[e.id])
        .map(({ id, revision }) => ({ id, revision, selected: q[id] === 'yes' }))
      if (choices.length) await tool('save_dictionary_review', { ...target, token, choices })
      return goal ? showGoal(id) : detail(id)
    },
  )
}

const $ = (q) => document.querySelector(q),
  app = $('#app'),
  dlg = $('#dialog'),
  esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const input = (name, label, type = 'text', val = '', required = true) =>
  '<label>' +
  esc(label) +
  '<input name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  esc(val) +
  '" ' +
  (required ? 'required' : '') +
  '></label>'
const otp = () => input('otp', 'Authenticator code', 'text')
  .replace('type="text"', 'type="text" inputmode="numeric" autocomplete="one-time-code"')
const submit = (t) => '<button class="primary" type="submit">' + esc(t) + '</button>'
async function api(action, b = {}) {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...b, action }),
  })
  const result = await r.json()
  if (!r.ok && ['create_task', 'create_subtask', 'replace_worker'].includes(b.name) && result.message && result.message !== 'Request refused')
    throw Error(result.message)
  if (!r.ok)
    throw Error(
      {
        vault_unavailable: 'Vault operation failed. Check the database, master password and key file.',
        integration_unavailable: 'The integration did not respond. Check the service on the main server.',
        forbidden: 'Access refused. Check your credentials and use a fresh code.',
        validation: 'Check your entries and try again.',
        invalid_redirect_uri: 'Enter 1 to 10 distinct, exact HTTPS redirect URLs, one per line. No wildcards, fragments, credentials, or OAuth response parameters.',
        invalid_scope: 'The requested access level does not match this client.',
        terminal_no_run: 'This task has no worker run.',
        terminal_finished: 'The run is no longer live. No input was sent or no snapshot remains.',
        terminal_offline: 'Device offline. No live terminal is available.',
        terminal_unsupported: 'Update the device to use its terminal.',
        terminal_delivery_unknown: 'Delivery unknown. Inspect the run before sending anything else.',
        terminal_busy: 'Too many pending terminal requests.',
        terminal_write_failed: 'Could not write to the terminal.',
        terminal_input_limit: 'Text input limit reached for this run.',
        unsupported_harness_combination: result.message || 'Unsupported harness option combination.',
        coordinator_required: result.message || 'Choose an active coordinator with task access.',
        unavailable: 'That device, profile or model is unavailable.',
        duplicate_definition: 'Use a unique term and remove repeated aliases.',
        context_limit: 'Choose up to six definitions totaling at most 8 KiB including formatting.',
        metadata_conflict: 'Someone edited this task. Copy your changes, select Refresh and reconcile before saving.',
        conflict: 'The current state does not allow that action.',
        rate_limited: 'Too many attempts. Try again later.',
      }[result.code] || 'Request failed. Check your session.',
    )
  return result
}
function showError(e) {
  $(dlg.open ? '#alert' : '#status').textContent = e.message
}
async function act(fn, btn) {
  try {
    if (btn) btn.disabled = true
    $('#alert').textContent = $('#status').textContent = ''
    await fn()
  } catch (e) {
    showError(e)
  } finally {
    if (btn) btn.disabled = false
  }
}
const bind = (q, fn) => $(q).addEventListener('click', (e) => act(fn, e.currentTarget))
function form(q, fn) {
  $(q).onsubmit = (e) => {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.target))
    act(() => fn(data), e.submitter)
  }
}
$('#close').onclick = () => dlg.close()
function modal(title, body) {
  $('#body').innerHTML = '<h2>' + esc(title) + '</h2>' + body
  $('#alert').textContent = ''
  if (!dlg.open) dlg.showModal()
  dlg.scrollTop = 0
}
async function register(c, otp) {
  await api('register', { ref: c.ref, otp })
  location.reload()
}
function seed(c) {
  return (
    '<p>Scan with your authenticator, or enter this key manually. Keep it private.</p><img alt="Authenticator setup" src="' +
    esc(c.qr) +
    '"><p><code>' +
    esc(c.seed) +
    '</code></p>' +
    otp()
  )
}
async function start() {
  setInterval(refreshTimes, 1000)
  setInterval(refreshFeed, 3000)
  document.addEventListener('visibilitychange', refreshFeed)
  setInterval(refreshDeviceProfiles, 10000)
  const s = await api('status')
  if (s.authenticated) return dashboard()
  const first = s.setup
  app.innerHTML =
    '<section class="panel login"><h1>' +
    (first ? 'Create your owner account' : 'Sign in to ATC') +
    '</h1>' +
    (first ? '<p>Use the one-time setup code. You’ll also need an authenticator app.</p>' : '') +
    '<form id="login">' +
    (first ? input('code', 'Setup code', 'password') : '') +
    input('username', 'Username') +
    input('password', first ? 'Password · 12 characters minimum' : 'Password', 'password') +
    (first ? '' : otp()) +
    submit(first ? 'Set up authenticator' : 'Sign in') +
    '</form></section>'
  form('#login', async (data) => {
    if (!first) {
      await api('password_login', data)
      return location.reload()
    }
    const c = await api('enroll', data)
    app.innerHTML =
      '<section class="panel login"><form id="register"><h2>Secure your account</h2>' +
      seed(c) +
      submit('Create account') +
      '</form></section>'
    form('#register', (v) => register(c, v.otp))
  })
}
async function dashboard() {
  $('#session').innerHTML = '<button id="logout">Sign out</button>'
  bind('#logout', async () => {
    await api('logout')
    location.href = '/'
  })
  const directWiki = /^#wiki-([a-z][a-z0-9-]{0,63})$/.exec(location.hash)
  if (directWiki) {
    wikiTopic=directWiki[1]
    tab='Wiki'
  }
  const ref = new URLSearchParams(location.search).get('consent')
  const state = await api('state', { ref })
  if (ref) {
    if (!state.consent) throw Error('Request expired. Restart from your coordinator.')
    const c = state.consent
    const role = c.scope === 'atc:write' ? 'Full task control' : 'Read-only'
    app.innerHTML =
      '<section class="panel login"><h1>Connect coordinator</h1><p>Only continue if you started this request and recognize the exact callback address.</p>' +
      '<p><strong>' + esc(c.name) + '</strong><br>' + esc(c.client) + '<br>' + esc(c.redirect_uri) + '</p>' +
      '<p>Requested access: <strong>' + esc(role) + '</strong> (' + esc(c.scope) + ').</p>' +
      '<form method="post" action="/consent"><input type="hidden" name="ref" value="' +
      esc(ref) +
      '">' +
      (!c.fixed_scope || c.scope === 'atc:read' ? '<button class="primary" name="role" value="read">Allow read-only access</button>' : '') +
      (c.scope === 'atc:write' ? '<button class="primary" name="role" value="full">Allow full task control</button>' : '') +
      '<button name="role" value="deny">Deny</button></form></section>'
    return
  }
  await render(state)
}
const defaultExcluded = ['verified_complete', 'complete_unverified']
let inbox = 'Important', inboxPage = 0
const pageSize = 20
const inboxItems = () => state.notifications.filter(n => !!n.important === (inbox === 'Important'))
let excluded = defaultExcluded
let state,
  tab = 'Tasks',
  filters = {},
  cursor = '',
  result
const menuGroups = {
  Tools: ['Tasks','Dictionary','Activity','Wiki','Questions','Blockers','Notifications',
    'PasswordManager','Devices','Profiles','Coordinators','Backups','Instructions'],
  'Owner settings': ['Tools','Settings'],
}
const menuTitle = k => ({Tools:'Tool access', PasswordManager:'PMFA', Profiles:'WAP', Instructions:'Default Instructions'})[k] || k
const menuIcons = {
  Tools:'M4 5h16M4 12h16M4 19h16M9 3v4m6 3v4m-7 3v4',
  PasswordManager:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  Browser:'M3 4h18v16H3zM3 9h18M6 6.5h.5M9 6.5h.5',
  Telegram:'M2 11 22 3l-4 18-7-6-4 3v-5l10-7-8 8z',
  Tasks:'M9 6h12M9 12h12M9 18h12M3 5l1.5 1.5L7 4M3 11l1.5 1.5L7 10M3 17l1.5 1.5L7 16',
  Goals:'M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l9-9m-4 0v4h4',
  Dictionary:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  Activity:'M2 12h5l3-9 4 18 3-9h5',
  Wiki:'M5 3h14v18H5zM9 7h6M9 11h6M9 15h3',
  Questions:'M21 11a9 8 0 0 1-12 7.5L4 21l1-5A9 8 0 1 1 21 11ZM10 9a2 2 0 1 1 3 1.7L12 12m0 3h.01',
  Blockers:'M8 3h8l5 5v8l-5 5H8l-5-5V8zM12 8v5m0 3h.01',
  Notifications:'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3zM10 20q2 2 4 0',
  Devices:'M3 4h18v13H3zM12 17v3m-4 0h8',
  Coordinators:'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 20v-1a7 5 0 0 1 14 0v1M17 5q5 3 0 6m2 4q3 1 3 5',
  Instructions:'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  Profiles:'M3 4h18v16H3zM11 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM6 16q3-4 6 0M15 9h3m-3 5h3',
  Backups:'M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5M12 7v5l3 2',
  Settings:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  External:'M6 18 18 6M7 6h11v11',
  Refresh:'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  Filter:'M3 6h18M6 12h12M9 18h6',
  Menu:'M3 6h18M3 12h18M3 18h18', Close:'M6 6l12 12M6 18 18 6'
}
const menuIcon = key => '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+menuIcons[key]+'"/></svg>'
const narrowMenu = matchMedia('(max-width: 900px)')
let menuHidden = false
function ownerMenu(counts) {
  return '<nav id="owner-menu" aria-label="Owner controls"><div class="drawer-title">Menu<button type="button" aria-label="Close menu" popovertarget="owner-menu" popovertargetaction="hide">'+menuIcon('Close')+'</button></div>' +
    Object.entries(menuGroups).map(([title,links]) =>
      '<section aria-label="'+title+'"><h2>'+title+'</h2>'+links.map(k=>
        '<button type="button" data-cmd="tab" data-id="'+k+'"'+(tab===k?' class="active" aria-current="page"':'')+'>'+
        menuIcon(k)+menuTitle(k)+'<span class="menu-count">'+(counts[k]||'')+'</span></button>'
      ).join('')+'</section>').join('')+'</nav>'
}
function syncMenu() {
  const nav=$('#owner-menu'), toggle=$('#menu-toggle')
  if (!nav) return
  const mobile=narrowMenu.matches
  if (nav.hidePopover && nav.matches(':popover-open')) nav.hidePopover()
  nav.hidden = mobile ? !nav.showPopover : menuHidden
  app.classList.toggle('menu-hidden',nav.hidden)
  if(mobile) {
    nav.setAttribute('popover','auto')
    toggle.setAttribute('popovertarget',nav.id)
    if (nav.showPopover) toggle.removeAttribute('aria-expanded')
    else toggle.setAttribute('aria-expanded','false')
  } else {
    nav.removeAttribute('popover')
    toggle.removeAttribute('popovertarget')
    toggle.setAttribute('aria-expanded',String(!nav.hidden))
  }
}
narrowMenu.addEventListener('change',syncMenu)
function mountMenu() {
  if (!$('#menu-toggle')) {
    $('header').insertAdjacentHTML('afterbegin','<button id="menu-toggle" type="button" aria-label="Menu" title="Menu" aria-controls="owner-menu">'+menuIcon('Menu')+'</button>')
    $('#menu-toggle').onclick=()=>{
      if (narrowMenu.matches) {
        const nav=$('#owner-menu')
        if (!nav.showPopover) {
          nav.hidden=!nav.hidden
          $('#menu-toggle').setAttribute('aria-expanded', String(!nav.hidden))
        }
        return
      }
      menuHidden=!menuHidden
      syncMenu()
    }
  }
  app.classList.add('workspace')
  syncMenu()
  const nav=$('#owner-menu')
  if (!nav.showPopover) nav.querySelector('.drawer-title button').onclick=()=>$('#menu-toggle').click()
}
const button = (label, cmd, id = '', kind = '') =>
  '<button type="button" class="' +
  kind +
  '" data-cmd="' +
  cmd +
  '" data-id="' +
  esc(id) +
  '">' +
  esc(label) +
  '</button>'
const option = (v, name, current) =>
  '<option value="' + esc(v) + '" ' + (v === current ? 'selected' : '') + '>' + esc(name) + '</option>'
const select = (name, title, options, value = '') =>
  '<label>' +
  esc(title) +
  '<select name="' +
  name +
  '">' +
  options
    .map((v) => (Array.isArray(v) ? option(...v, value) : option(v, v.replaceAll('_', ' '), value)))
    .join('') +
  '</select></label>'
const check = (name, title, on) =>
  '<label><input type="checkbox" name="' +
  name +
  '" ' +
  (on ? 'checked' : '') +
  '> ' +
  esc(title) +
  '</label>'
const area = (name, title, value = '', required = false) =>
  '<label>' +
  esc(title) +
  '<textarea name="' +
  name +
  '" ' +
  (required ? 'required' : '') +
  '>' +
  esc(value) +
  '</textarea></label>'
const tones = new Map()
for (const [tone, labels] of Object.entries({
  good: ['verified_complete', 'online', 'connected', 'active', 'enabled', 'approved', 'accepted', 'ready', 'live at capture'],
  danger: ['failed', 'blocked', 'revoked', 'offline', 'expired', 'declined', 'version mismatch', 'rejected'],
  attention: ['paused', 'waiting_for_answers', 'approval_required', 'pending', 'pending_activation', 'pending_reload',
    'possibly stalled', 'stall', 'delivery', 'terminal', 'offered', 'unread', 'possibly waiting at capture'],
  info: ['running', 'queued', 'worker_reported_complete', 'complete_unverified', 'device', 'profile', 'backup', 'update', 'handoff'],
})) for (const label of labels) tones.set(label, tone)
const tag = (t, tone = tones.get(String(t).toLowerCase()) || 'neutral') =>
  '<span class="tag ' + tone + '">' + esc(t?.replaceAll('_', ' ')) + '</span>'
function elapsed(ms) {
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  const [size, unit] = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']]
    .find(([size]) => seconds >= size) || [1, 'second']
  const n = Math.floor(seconds / size)
  return n + ' ' + unit + (n === 1 ? '' : 's') + ' ago'
}
function time(s) {
  const ms = typeof s === 'number' ? s : /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? Date.parse(s) : NaN
  if (!Number.isFinite(new Date(ms).getTime())) return ''
  const iso = new Date(ms).toISOString()
  return '<time datetime="' + iso + '" title="' + iso + '">' + elapsed(ms) + '</time>'
}
let feedClockOffset = 0
function workerDuration(elapsed, starts) {
  const now = Date.now() + feedClockOffset
  const total = Math.floor(starts.reduce((sum, start) => sum + Math.max(0, now - start), elapsed) / 1000)
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}
function workerTimer(t) {
  const w = t.worker_time
  if (!w) return ''
  const running = w.activeStarts.length > 0
  const note = w.incomplete ? 'Some run times are missing. Only recorded time is shown.' :
    w.estimated ? 'Estimated using dispatch times for older runs.' : 'Total time across this task’s worker runs, excluding gaps.'
  const live = running ? ' data-elapsed="' + w.elapsed + '" data-starts="' + w.activeStarts.join(',') + '"' : ''
  return '<span class="worker-time' + (running ? ' ticking' : '') + '" title="' + note + '">' +
    '<span class="clock-label">Worker time ' + (w.incomplete ? '≥' : w.estimated ? '≈' : '') + '</span>' +
    '<strong' + live + '>' + workerDuration(w.elapsed, w.activeStarts) + '</strong></span>'
}
function refreshTimes() {
  for (const el of document.querySelectorAll('.worker-time [data-starts]')) {
    el.textContent = workerDuration(Number(el.dataset.elapsed), el.dataset.starts.split(',').map(Number))
  }
  for (const el of document.querySelectorAll('time[datetime]')) {
    const value = elapsed(Date.parse(el.dateTime))
    if (el.textContent !== value) el.textContent = value
  }
}
function creator(t) {
  const name=t.created_by_name || (t.created_by==='owner'?'Owner':'')
  const by=name ? 'Created by '+esc(name) : 'Creator not recorded'
  const lead=t.assigned_coordinator_name
  return '<small>'+by+'</small>'+(lead ? '<small>Coordinator · '+esc(lead)+'</small>' : '')
}
const row = (html) => '<div class="row">' + html + '</div>'
const card = (title, body, controls = '') =>
  '<article class="collection-card"><h3>' + esc(title) + '</h3><div class="card-body">' + body + '</div>' +
  (controls ? '<div class="row card-actions">' + controls + '</div>' : '') + '</article>'
const collection = (items, empty, grid = false) =>
  items.length
    ? '<div class="' + (grid ? 'grid' : '') + '">' + items.join('') + '</div>'
    : '<section class="panel muted">' + esc(empty) + '</section>'
const localPages = new Map()
function pagination(previous,next,description,command) {
  if (previous === null && next === null) return ''
  return '<div class="row" role="group" aria-label="Pagination">' +
    (previous === null ? '' : button('Previous',command,previous)) +
    '<small aria-live="polite">' + esc(description) + '</small>' +
    (next === null ? '' : button('Next',command,next)) + '</div>'
}
function localCollection(key,rows,make,empty,grid=false) {
  const pages = Math.max(1,Math.ceil(rows.length/pageSize))
  const current = Math.min(pages-1,Math.max(0,localPages.get(key)||0))
  localPages.set(key,current)
  const start = current*pageSize
  return collection(rows.slice(start,start+pageSize).map(make),empty,grid) +
    pagination(current ? key+':'+(current-1) : null,current+1<pages ? key+':'+(current+1) : null,
      'Page ' + (current+1) + ' of ' + pages + ' · ' + (start+1) + '–' + Math.min(start+pageSize,rows.length) +
        ' of ' + rows.length,'page-local')
}
function cursorControls(next,command,offset,count) {
  const start = Number(offset || 0)
  return pagination(start ? String(Math.max(0,start-pageSize)) : null,next || null,
    'Page ' + (Math.floor(start/pageSize)+1) + (tab === 'Tasks' ? ' · Groups ' : ' · ') + (start+1) + '–' + (start+count),command)
}
const devices = () => state.devices.filter((d) => d.approved && !d.revoked).map((d) => [d.id, d.name])
const profiles = () => state.profiles.filter((p) => !p.disabled).map((p) => [p.id, p.name])
const choices = (list) => [['', 'Any'], ...list]
const tool = (name, args = {}) => api('tool', { name, args })
function promptForm(title, fields, done, fn) {
  modal(title, '<form id="prompt">' + fields + submit(done) + '</form>')
  form('#prompt', fn)
}
async function refresh() {
  dlg.close()
  await render(await api('state'))
}
async function render(s) {
  state = s
  const counts = {
    Tools: s.tools?.requests?.filter(r=>r.stage==='owner').length,
    Notifications: s.notifications.filter((n) => n.important && !n.read).length,
    Questions: s.tasks.filter((t) => t.status === 'waiting_for_answers').length,
  }
  app.innerHTML =
    ownerMenu(counts) + '<div class="workspace-page"><div class="row spread"><h1 tabindex="-1">' +
    (tab==='Profiles'?'Worker Agent Profiles (WAP)':menuTitle(tab)) +
    '</h1>' +
    row(
      (s.update ? tag('Update available · ' + s.update.parts) : '') +
        '<button type="button" data-cmd="refresh" class="page-refresh" aria-label="Refresh" title="Refresh">'+menuIcon('Refresh')+'<span>Refresh</span></button>' +
        (tab === 'Tasks' ? button('New task', 'new', '', 'primary') : '') +
        (tab === 'Wiki' ? wikiLink(wikiHome, 'GitHub Wiki', 'wiki-home') : ''),
    ) +
    '</div><div id="content"></div></div>'
  mountMenu()
  const node = $('#content'),
    v = s.settings
  if (tab !== 'Blockers') refreshBlockerCount(node)
  if (tab === 'Tools') return renderTools(node,s)
  if (tab === 'PasswordManager') return renderVault(node,s)
  if (tab === 'Dictionary') return dictionaryPage(node)
  if (tab === 'Tasks' || tab === 'Activity') {
    const status = [
      'unassigned',
      'queued',
      'running',
      'waiting_for_answers',
      'paused',
      'failed',
      'worker_reported_complete',
      'complete_unverified',
      'verified_complete',
      'cancelled',
    ]
    const opts = filters
    node.innerHTML =
      (tab === 'Tasks'
        ? '<div class="metrics">' +
          [
            ['Running', s.tasks.filter((t) => t.status === 'running').length],
            ['Queued', s.tasks.filter((t) => t.status === 'queued').length],
            ['Need answers', counts.Questions],
            ['Online devices', s.devices.filter((d) => d.status === 'online').length],
          ]
            .map(([k, n]) => '<div><small>' + k + '</small><strong>' + n + '</strong></div>')
            .join('') +
          '</div>'
        : '') +
      '<form id="filters"><div class="row filter-bar">' +
      '<label class="feed-search"><span>Search</span><input name="text" type="search" enterkeyhint="search" placeholder="Search ' +
        tab.toLowerCase() + '" value="' + esc(opts.text) + '"></label>' +
      '<button id="filter-toggle" type="button" aria-expanded="false" aria-controls="filter-fields more">' +
        menuIcon('Filter') + '<span>Filters</span></button>' +
      '<div id="filter-fields">' +
      select('status', 'Status', choices(status), opts.status) +
      (tab === 'Tasks' ? '<details><summary>Exclude statuses (' + excluded.length + ')</summary><div class="exclusions">' +
        status.map(k => check('exclude_' + k, k[0].toUpperCase() + k.slice(1).replaceAll('_', ' '), excluded.includes(k))).join('') +
        button('Clear exclusions', 'clear-exclusions') + '</div></details>' : '') +
      '<button type="button" data-cmd="filters" aria-expanded="false" aria-controls="more">More filters</button></div>' +
      '<div id="more" class="row" hidden>' +
      (tab === 'Tasks' ? labelInputs(opts, true) : '') +
      select('device_id', 'Device', choices(s.devices.map((d) => [d.id, d.name])), opts.device_id) +
      select('profile_id', 'Profile', choices(s.profiles.map((p) => [p.id, p.name])), opts.profile_id) +
      select(
        'coordinator_id',
        'Coordinator',
        choices(s.coordinators.map((g) => [g.id, g.name + ' · ' + g.scope])),
        opts.coordinator_id,
      ) +
      input('date_from', 'From UTC', 'date', opts.date_from, false) +
      input('date_to', 'To UTC', 'date', opts.date_to, false) +
      '</div>' + submit('Apply') + button('Reset', 'reset') +
      '</div></form><div class="feed-header"><span id="feed-count"></span><small id="feed-status"></small></div><div id="matches"></div>'
    const toggle = $('#filter-toggle')
    const indicateFilters = () => {
      const count = Object.keys(filters).filter(k => k !== 'text').length +
        Number(tab === 'Tasks' && (excluded.length !== defaultExcluded.length || excluded.some(k => !defaultExcluded.includes(k))))
      toggle.querySelector('span').textContent = count ? 'Filters (' + count + ')' : 'Filters'
    }
    indicateFilters()
    toggle.onclick = () => {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'))
    }
    form('#filters', async (data) => {
      if (tab === 'Tasks') {
        parseLabels(data, true)
        excluded = status.filter(k => data['exclude_' + k])
        for (const k of status) delete data['exclude_' + k]
        $('#filters summary').textContent = 'Exclude statuses (' + excluded.length + ')'
      }
      filters = Object.fromEntries(Object.entries(data).filter(([, v]) => v))
      cursor = ''
      await search()
      indicateFilters()
      if (toggle.offsetWidth && toggle.getAttribute('aria-expanded') === 'true') {
        toggle.setAttribute('aria-expanded','false')
        toggle.focus({preventScroll:true})
        $('#filters').scrollIntoView({block:'nearest'})
      }
    })
    await search()
  } else if (tab === 'Questions')
    node.innerHTML = localCollection('Questions',
      s.tasks.filter((t) => t.status === 'waiting_for_answers'), taskCard, 'No unanswered batches.')
  else if (tab === 'Blockers') await showBlockers(node)
  else if (tab === 'Notifications') {
    const items = inboxItems()
    const pages = Math.max(1, Math.ceil(items.length / pageSize))
    inboxPage = Math.min(inboxPage, pages - 1)
    node.innerHTML =
      '<div class="row" role="group" aria-label="Notification filters">' +
      ['Important', 'Other'].map(k => button(k, 'inbox', k)).join('') + '</div>' +
      row((items.some(n => !n.read) ? button('Mark all ' + inbox + ' read', 'read') : '') +
        (s.notifications.some(n => n.read) ? button('Clear read in both tabs', 'clear') : '')) +
      collection(
        items.slice(inboxPage * pageSize, (inboxPage + 1) * pageSize).map((n) =>
          card(
            n.title,
            row(tag(n.category) + time(n.created_at) + (n.read ? '' : tag('Unread'))) +
              '<p>' +
              esc(n.body) +
              '</p>',
            (n.read ? '' : button('Mark read', 'read', n.id)) + (n.category === 'terminal' && n.run_id
              ? button('Inspect terminal', 'terminal', n.link + '/' + n.run_id)
              : button('Open', 'link', n.link)),
          ),
        ),
        'No notifications in ' + inbox + '.',
      ) +
      (pages === 1 ? '' : row(
        (inboxPage ? button('Previous', 'inbox-page', inboxPage - 1) : '') +
        '<span role="status">Page ' + (inboxPage + 1) + ' of ' + pages + '</span>' +
        (inboxPage + 1 < pages ? button('Next', 'inbox-page', inboxPage + 1) : '')))
    for (const el of node.querySelectorAll('[data-cmd="inbox"]'))
      el.setAttribute('aria-pressed', String(el.dataset.id === inbox))
  } else if (tab === 'Devices') {
    node.innerHTML =
      row(button('Pair device', 'pair', '', 'primary') + button('Refresh devices', 'refresh') + button('Diagnostics', 'diagnostics')) +
      localCollection('Devices',
        s.devices, (d) =>
          card(
            d.name,
            row(
              tag(d.status) +
                (d.is_default ? tag('Default') : '') +
                (d.compatible === false ? tag('Version mismatch') : ''),
            ) +
              '<p>' +
              esc([d.platform, d.version].filter(Boolean).join(' · ')) +
              '</p><small>' +
              esc(d.id) +
              '</small><p>Last seen ' +
              (time(d.last_seen) || 'Never') +
              '</p>',
            d.revoked
              ? button('Worker Agent Profiles','wap-open',d.id)
              : !d.approved
                ? button('Approve device', 'approve_device', d.id)
                : button('Device permissions','access-rules',d.id) + button('Service permissions','access-rules','unit:'+d.id) +
                  button('Defaults', 'defaults', d.id) + button('Revoke', 'revoke_device', d.id, 'danger') +
                  button('Worker Agent Profiles','wap-open',d.id,'primary') +
                  (d.status === 'online' && d.assisted && s.profiles.some(p =>
                    p.kind === 'official_' + d.assisted && !p.disabled && !d.active?.[p.id])
                    ? button('Approve ' + (d.assisted === 'codex' ? 'Codex' : 'Claude') + ' profile', 'approve_profile_web', d.id, 'primary') : ''),
          ),
        'Pair a Linux device to start running tasks.',
        true,
      )
  } else if (tab === 'Wiki') renderWiki(node,s.wiki)
  else if (tab === 'Coordinators')
    coordinatorPage(node, s)
  else if (tab === 'Profiles') wapPage(node,s)
  else if (tab === 'Instructions') instructionsPage(node,s)
  else if (tab === 'Backups')
    node.innerHTML =
      '<p><strong>Unencrypted archives contain credentials and full task history.</strong> Store them privately. Restore replaces this instance’s state and signs you out. Use only trusted ATC archives.</p>' +
      row(button('Create backup', 'backup_create', '', 'primary') + button('Restore from ZIP', 'restore')) +
      localCollection('Backups',
        s.backups, (b) =>
          card(
            b.kind === 'manual' ? 'Manual backup' : 'Automatic backup',
            time(b.created_at) +
              '<p>' +
              Math.ceil(b.bytes / 1024) +
              ' KiB</p><small>SHA-256 ' +
              esc(b.checksum) +
              '</small>',
            button('Download', 'download', b.id) + button('Restore', 'restore', b.id),
          ),
        'No backup archives.',
        true,
      )
  else settingsPage(node, v)
  if (tab === 'Profiles') refreshDeviceProfiles()

}
function waitingLine(w) {
  if (!w) return ''
  const action = w.actor === 'None' ? '' : ' · ' + esc(w.actor) + ' → ' + esc(w.next_step)
  return '<p><strong>Why it’s waiting</strong> · ' + esc(w.blocker) + action +
    '<br><small>Last progress · ' + (time(w.last_progress_at) || 'Unknown') +
    ' · Source · ' + esc(w.source) + '</small></p>'
}
function checkpointPanel(c) {
  if (!c) return ''
  const d = c.owner_decision
  return '<section><h3>Resume checkpoint · ' + (c.revision ? 'v' + esc(c.revision) : 'Current state') +
    '</h3><p>Verified result · ' + (c.verified ? 'Owner confirmed completion ' + time(c.verified.at) +
      ' · ' + esc(c.verified.activity_id) : 'Unknown') +
    '<br>Worker-reported result · ' + (c.worker_reported ? esc(c.worker_reported.progress_id) +
      ' · ' + time(c.worker_reported.at) : 'Unknown') +
    '<br>Owner scope decision · ' + (d ? esc(d.decision) + (d.current ? ' · current' : ' · historical') +
      ' · ' + esc(d.scope_ref) + ' · ' + time(d.at) : 'None recorded') +
    (c.owner_plan ? '<br>Historical owner plan approval · ' + esc(c.owner_plan.question_id) + ' · ' + time(c.owner_plan.at) : '') +
    '<br>Pending questions · ' + (c.pending_questions.map(q => esc(q.id)).join(', ') || 'None visible') +
    '<br>Next step · ' + esc(c.next_step) + '</p>' +
    '<details><summary>Revision history (' + c.history.length + ')</summary>' +
    c.history.slice().reverse().map(r => '<p>v' + esc(r.revision) + ' · ' + time(r.at) + ' · ' +
      esc(r.event) + ' · ' + esc(r.by) + '<br>' + esc(r.status) + ' · ' + esc(r.waiting.blocker) +
      ' · ' + esc(r.waiting.next_step) + (r.progress_id ? '<br>' + esc(r.progress_id) : '') +
      (r.owner_decision ? '<br>Owner · ' + esc(r.owner_decision.decision) + ' · ' + esc(r.owner_decision.scope_ref) : '') +
      '</p>').join('') + '</details></section>'
}
const wikiHome = 'https://github.com/tusx/agent-task-coordinator/wiki'
function wikiLink(url, label, style = 'wiki-link') {
  return '<a class="' + style + '" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" ' +
    'title="Opens in a new tab"><span>' + esc(label) + '</span>' + menuIcon('External') + '</a>'
}
function wikiDirectory(topics, articleURL) {
  const groups = [
    ['Getting started', 'Dictionary', ['start-here', 'owner-and-access', 'install-atc']],
    ['Tasks and review', 'Tasks', ['task-structure', 'blockers', 'review']],
    ['Roles and tools', 'Coordinators', ['coordinator-workflow', 'worker-workflow', 'coordinator-tool-reference', 'worker-tool-reference']],
    ['Devices and profiles', 'Devices', ['devices-and-harnesses', 'model-settings', 'profile-reload', 'update-atc']],
  ]
  const remaining = new Map(topics.map(t => [t.id, t]))
  function group(title, icon, ids) {
    const links = ids.map(id => {
      const t = remaining.get(id)
      if (!t) return ''
      remaining.delete(id)
      return wikiLink(articleURL(t), t.title)
    }).join('')
    return links ? '<section class="wiki-group"><h2>' + menuIcon(icon) + esc(title) + '</h2>' + links + '</section>' : ''
  }
  return '<section class="wiki-directory" aria-label="Wiki topics">' +
    groups.map(([title, icon, ids]) => group(title, icon, ids)).join('') +
    group('More topics', 'Wiki', [...remaining.keys()]) + '</section>'
}
let wikiTopic=''
function renderWiki(node,guide) {
  if (!node.isConnected || tab !== 'Wiki') return
  if (!guide) {
    node.textContent = 'The Wiki could not load with this dashboard. Refresh ATC and sign in again if prompted.'
    return
  }
  const topics=guide.topics || []
  const references=guide.references || []
  const current=[...topics,...references].find(t=>t.id===wikiTopic)
  const articleURL=t=>wikiHome+'/ATC-Guide#'+t.title.toLowerCase().replace(/[^a-z0-9 -]/g,'').replace(/ +/g,'-')
  const command=()=> ''
  const article=t=>'<section class="panel" id="wiki-' + esc(t.id) + '"><h2>' + esc(t.title) + '</h2>' +
    (t.procedure ? '<h3>Before you start</h3><p>' + esc(t.procedure.before) +
      '</p><h3>Steps</h3><ol>' + t.procedure.steps.map(p=>'<li>' + esc(p) + '</li>').join('') +
      '</ol>' + command(t) + '<h3>Check it worked</h3><p>' + esc(t.procedure.verify) +
      '</p><h3>If it doesn’t work</h3><p>' + esc(t.procedure.recover) + '</p>' :
      t.paragraphs.map(p=>'<p>' + esc(p) + '</p>').join('') + command(t)) + '</section>'
  node.innerHTML = current
    ? button('All Wiki topics','wiki-topic','') + (current.group
        ? article(current)
        : '<p>'+wikiLink(articleURL(current), current.title)+'</p>')
    : wikiDirectory(topics, articleURL) +
      (references.length ? '<details class="wiki-tools"' + (localPages.get('WikiTools') ? ' open' : '') +
        '><summary>MCP tool reference</summary>' +
        localCollection('WikiTools',references,t=>button(t.title+(t.group==='worker-tool'?' · Worker':''),'wiki-topic',t.id),
          'No reference entries') + '</details>' : '')
}
let wapDevice='', deviceProfileRefresh=false
function wapPage(node,s) {
  const list=s.devices.filter(d=>d.approved||d.revoked)
  if(!list.some(d=>d.id===wapDevice))wapDevice=(list.find(d=>d.is_default)||list.find(d=>!d.revoked)||list[0])?.id||''
  const device=list.find(d=>d.id===wapDevice)
  const positions=new Map((s.device_profile_statuses||[]).find(d=>d.id===wapDevice)?.profiles.map(p=>[p.id,p])||[])
  node.innerHTML='<div class="wap-toolbar">'+(device?select('wap_device','Device',list.map(d=>[d.id,d.name+' · '+d.status]),wapDevice):'<span>No paired device</span>')+
    button('New profile','wap-new','','primary')+'</div>'+
    localCollection('Profiles',s.profiles,p=>{
      const x=positions.get(p.id), key=wapDevice+':'+p.id
      const enabled=x?.state==='enabled', added=!!x?.active_version
      const action=(name,mode,style='')=>button(name,'wap-'+mode,key,style)
      const status=x?.state|| (p.disabled?'disabled':'not_added')
      const auth=({signed_in:'Signed in',sign_in_required:'Sign-in required',unknown:'Sign-in not verified'})[x?.auth]
      const versions='<dl class="wap-versions">'+[['Latest',p.version],['Activated',x?.active_version],['Loaded',x?.confirmed_version]]
        .map(([title,value])=>'<dt>'+title+'</dt><dd>'+esc(value||'—')+'</dd>').join('')+'</dl>'
      let controls=''
      if(device&&!device.revoked&&x&&!p.disabled&&!x.working){
        if(x.pending)controls+=action('Cancel activation','cancel')
        else if(x.state==='disabled')controls+=action('Enable on device','enable','primary')
        else if(!enabled && x.can_install)controls+=action(added?'Approve again':'Add to device','install','primary')
        else if(enabled && x.active_version!==p.version && x.can_install)controls+=action('Apply latest','install','primary')
        if(enabled && !x.default_profile)controls+=action('Disable on device','disabled')
        if(added && x.state!=='revoked' && !x.default_profile)controls+=action('Revoke on device','revoked','danger')
        if(enabled&&taskCapabilities(device.id,p.id)?.permission_modes?.length)controls+=button('Harness defaults','harness-defaults',key)
        if(p.reload_eligible && x.active_version!==p.version && !p.reload_approved)controls+=button('Approve idle reload','profile_approve_idle_reload',p.id)
      }
      return card(p.name,row(tag(status)+(x?.default_profile?tag('Default'):'')+(auth?tag(auth):''))+
        (x?'<p>'+esc(x.label)+'</p>':'')+versions+
        (x&&!x.preset&&!p.disabled&&(!added||x.active_version!==p.version)?'<p>Review this command locally with <code>scripts/fetch-profiles.sh</code>.</p>':'')+
        (p.experimental?'<small>Custom adapter · '+(p.capabilities?.bridge_tools?'Bridge enabled':'Text output only')+'</small>':'')+
        '<details class="wap-manage"><summary>Manage profile</summary>'+row(
          button('View','profile-view',p.id)+button('Permissions','access-rules',p.id)+button('Instructions','instruction-edit',p.id)+
          button('Edit','edit',p.id)+button(p.disabled?'Enable globally':'Disable globally','profile_toggle',p.id)+
          button('Delete globally','profile_delete',p.id,'danger'))+'</details>',
          controls||button('View profile','profile-view',p.id))
    },'No worker agent profiles. Create one to get started.',true)
  const choice=node.querySelector('[name=wap_device]')
  if(choice)choice.onchange=()=>{wapDevice=choice.value;localPages.delete('Profiles');wapPage(node,s)}
}
async function refreshDeviceProfiles() {
  if(tab!=='Profiles'||deviceProfileRefresh||dlg.open||document.hidden)return
  const node=$('#content'), s=state
  if(!node)return
  deviceProfileRefresh=true
  try {
    const {devices}=await api('device_profile_status')
    if(!node.isConnected || state!==s || tab!=='Profiles'||dlg.open||!devices||node.querySelector('details[open]'))return
    if(JSON.stringify(devices)!==JSON.stringify(s.device_profile_statuses)){
      s.device_profile_statuses=devices
      wapPage(node,s)
    }
  }catch{}finally{deviceProfileRefresh=false}
}
async function wapCommand(cmd,id){
  if(cmd==='wap-open'){
    wapDevice=id
    localPages.delete('Profiles')
    return command('tab','Profiles')
  }
  if(cmd==='wap-new'){
    const presets=state.wap_presets||{}, d=state.devices.find(d=>d.id===wapDevice)
    const rows=Object.entries(presets).map(([k,p])=>[k,p.name+(d&&!d.available?.includes(k)?' · Not detected':'')])
    promptForm('New worker agent profile',
      select('preset','Harness',[...rows,['custom','Custom executable']])+
      '<div id="presetPreview"></div>'+input('name','Profile name','text','',false),'Continue',data=>{
        if(data.preset==='custom')return profileForm({name:data.name})
        const name=data.name.trim()||presets[data.preset].name
        return protectedAction('Create '+name,async auth=>{
          const result=await api('wap_create',{name,preset:data.preset,...auth})
          const next=await api('state')
          const index=next.profiles.findIndex(p=>p.id===result.id)
          localPages.set('Profiles',Math.max(0,Math.floor(index/pageSize)))
          dlg.close()
          await render(next)
          const target=[...document.querySelectorAll('[data-cmd=profile-view]')].find(el=>el.dataset.id===result.id)
          target?.closest('article')?.scrollIntoView({block:'center'})
        })
      })
    const choice=$('#prompt [name=preset]')
    choice.onchange=()=>{
      const key=choice.value,p=presets[key]
      $('#prompt [name=name]').placeholder=p?.name||'Custom profile'
      $('#presetPreview').innerHTML=p?'<pre>'+esc([key,...p.args].join(' '))+'</pre><p>'+
        (['codex','claude'].includes(key)?'Native ATC bridge and resume.':'Text output only. Uses the harness configuration on the device. No ATC bridge or session resume.')+
        ' Add the saved profile to a device separately.</p>':'<p>Review and activate custom commands locally.</p>'
    }
    choice.onchange()
    return
  }
  const [deviceId,profileId]=id.split(':')
  const p=state.profiles.find(x=>x.id===profileId),d=state.devices.find(x=>x.id===deviceId)
  const mode=cmd.slice(4)
  const verb=({install:'Approve',cancel:'Cancel activation of',disabled:'Disable',revoked:'Revoke',enable:'Enable'})[mode]
  if(!p||!d||!verb)return
  return promptForm(verb+' '+p.name+' on '+d.name,
    '<p>Version · '+esc(p.version)+'</p>'+
    (mode==='install'?'<p>Installs the approved preset when idle. Approval expires in two minutes. This does not start a task.</p>':'')+
    (mode==='revoked'?'<p>Stops future launches on this device until approved again. The cached profile remains on disk.</p>':'')+otp(),verb,
    async auth=>{await api('wap_device',{id:deviceId,profile_id:profileId,version:p.version,mode,...auth});await refresh()})
}
function instructionTargets(s) {
  return [
    ['Everyone',[['workers','All workers'],['coordinators','All coordinators']]],
    ['Worker agent profiles',s.profiles.map(p=>[p.id,p.name])],
    ['Coordinators',s.coordinators.filter(g=>!g.revoked&&g.expires>Date.now()).map(g=>[g.id,g.name])]
  ]
}
function instructionsPage(node,s){
  node.innerHTML='<p>Workers receive instructions at launch and resume. Coordinators receive them when connecting and can refresh them through MCP. Individual instructions follow the global text.</p>'+
    instructionTargets(s).map(([title,items])=>'<h2>'+esc(title)+'</h2>'+collection(items.map(([id,name])=>{
      const r=s.default_instructions?.[id]
      return card(name,'<p class="instruction-preview">'+esc(r?.text||'No instructions set.')+'</p>'+
        '<small>'+(r?.editors?.length?esc(r.editors.length)+' delegated editors':'Owner edits only')+(r?.updated_at?' · '+time(r.updated_at):'')+'</small>',
        button('Edit instructions','instruction-edit',id))
    }),'None available.',true)).join('')
}
function editInstructions(id) {
  const title=instructionTargets(state).flatMap(x=>x[1]).find(x=>x[0]===id)?.[1]
  if(!title)return
  const r=state.default_instructions?.[id]||{revision:0,editors:[]}
  const choices=state.instruction_editors||state.task_coordinator_choices||[]
  promptForm('Instructions · '+title,
    area('text','Instructions (up to 3,000 characters and 4 KiB)',r.text)+
    '<p>Leave empty to clear. Do not include secrets. Instructions do not grant permissions.</p>'+
    '<fieldset><legend>Allow MCP edits for this target</legend>'+
    choices.map((c,i)=>check('editor_'+i,c.name,r.editors.includes(c.id))).join('')+
    '<small>Only selected write-enabled coordinators may edit. Deny in Tool access overrides this selection. Only you can change this list.</small></fieldset>'+
    otp(),'Save instructions',async data=>{
      const editors=choices.filter((c,i)=>data['editor_'+i]).map(c=>c.id)
      await api('instruction_save',{target:id,revision:r.revision,text:data.text,editors,otp:data.otp})
      await refresh()
    })
}
function labelBlockerCount(node, page) {
  if (!node.isConnected || !Number.isSafeInteger(page.total) || page.total < 0) return
  const badge = $('nav [data-id="Blockers"] .menu-count')
  if (badge) badge.textContent = page.total || ''
}
async function refreshBlockerCount(node) {
  try {
    labelBlockerCount(node, await tool('list_blockers', {limit:1}))
  } catch {
    // A badge check cannot prevent the rest of the dashboard from loading.
  }
}
function quickBlockerForm(b) {
  const reply = b.quick_reply
  if (!reply || !reply.questions.length) return ''
  const fields = reply.questions.map(q=>{
    const label = q.text + (q.required ? ' *' : '')
    if (!q.options.length) return input(q.id,label,'text','',q.required)
    const details = '<ul>' + q.options.map(o=>'<li><strong>' + esc(o.label) + '</strong><br>' +
      (o.project ? 'Project impact: ' + esc(o.project) + '<br>' : 'Project impact not supplied.<br>') +
      (o.maintenance ? 'Maintenance: ' + esc(o.maintenance) : 'Maintenance impact not supplied.') + '</li>').join('') + '</ul>'
    return select(q.id,label,[['','Choose an option'],...q.options.map(o=>[o.value,o.label])]) + details +
      input('custom_'+q.id,'Or write your own answer','text','',false)
  }).join('')
  return '<form data-blocker-reply="' + esc(b.task_id) + '">' + fields + submit('Send answer to worker') + '</form>'
}
async function showBlockers(node = $('#content')) {
  const requested = cursor
  const page = await tool('list_blockers', {limit:pageSize, ...(requested ? {cursor:requested} : {})})
  if (!node.isConnected || tab !== 'Blockers' || requested !== cursor) return
  if (Number(requested) > 0 && !page.blockers.length) {
    cursor = String(Math.max(0,Number(requested)-pageSize))
    return showBlockers(node)
  }
  labelBlockerCount(node, page)
  node.innerHTML = (page.with_coordinator ? '<p>' + esc(page.with_coordinator) +
    ' answered and with a coordinator.</p>' : '') + (page.waiting_for_worker ? '<p>' + esc(page.waiting_for_worker) + ' answered and waiting for a worker slot.</p>' : '') + collection(page.blockers.map(b => card(
    b.title,
    row(tag(b.blocker) + tag(b.responsible_role) + (b.last_progress_at ? time(b.last_progress_at) : '')) +
      '<p><strong>Task type:</strong> ' + esc({main:'Main task',subtask:'Subtask',single:'Main task'}[b.task_kind] || 'Task') +
      (b.task_created_at ? ' · Created ' + time(b.task_created_at) : '') + '</p>' +
      '<p><strong>Coordinator:</strong> ' + esc(b.assigned_coordinator || 'Not assigned') + '</p>' +
      '<p><strong>Last recorded step:</strong> ' + esc(b.last_step || 'No progress summary recorded') + '</p>' +
      (b.last_step_at && !b.blocker_reported_at ? '<p>Step recorded ' + time(b.last_step_at) + '</p>' : '') +
      (b.blocker_reported_at ? '<p>Blocker reported ' + time(b.blocker_reported_at) + '</p>' : '') +
      (b.blocker_detail ? '<p><strong>Worker’s finding:</strong> ' + esc(b.blocker_detail) + '</p>' : '') +
      '<p><strong>Suggested next step:</strong> ' + esc(b.suggested_next_step || b.next_step) + '</p>' + (!b.quick_reply ?
        '<p><small>' + (b.status === 'waiting_for_answers'
          ? 'This item needs separate review before it can continue.'
          : 'No question to answer yet.') + '</small></p>' : '') + quickBlockerForm(b),
    b.quick_reply ? '' : button('Task details', 'task', b.task_id),
  )), 'No blocked tasks.') + cursorControls(page.next_cursor,'page-blockers',requested,page.blockers.length)
  for (const b of page.blockers) {
    if (!b.quick_reply) continue
    const el = [...node.querySelectorAll('form[data-blocker-reply]')].find(el=>el.dataset.blockerReply === b.task_id)
    if (!el) continue
    form('form[data-blocker-reply="' + b.task_id + '"]', async (data) => {
      const answers = b.quick_reply.questions.flatMap(q=>{
        const answer = String(data['custom_'+q.id] || data[q.id] || '').trim()
        if (!answer && q.required) throw Error('Answer each required question before sending.')
        return answer ? [{question_id:q.id,answer}] : []
      })
      await tool('submit_blocker_answer',{task_id:b.task_id,batch_id:b.quick_reply.batch_id,
        run_id:b.quick_reply.run_id,answers})
      cursor = ''
      await showBlockers(node)
    })
  }
}
function parentLink(id) {
  const title = state.tasks.find((task) => task.id === id)?.title || id
  return button('Main task · ' + title, 'task', id, 'parent-link')
}
function subtaskSection(items, content) {
  if (!items.length) return ''
  return '<section class="subtasks"><h3>Subtasks · ' + items.length +
    '</h3>' + items.map(content).join('') + '</section>'
}
function latestWork(t) {
  const progress = t.last_progress ?? t.why_waiting?.last_progress_at
  const ms = (v) => typeof v === 'number' ? v : Date.parse(v) || 0
  return t.worker_time?.latest ?? Math.max(ms(progress), ms(t.updated_at), ms(t.created_at))
}
function compactSubtask(t) {
  return '<div class="subtask-row">' + button(t.title, 'task', t.id, 'subtask-title') +
    tag(t.status) + '<span class="subtask-clock">' + workerTimer(t) + time(latestWork(t) || null) + '</span>' +
    '<label class="subtask-select"><input type="checkbox" name="delete" value="' + esc(t.id) +
    '" title="Select for deletion" aria-label="Select for deletion · ' + esc(t.title) + '"></label></div>'
}
function subtaskPreview(items) {
  if (!items.length) return ''
  const active = t => Number(t.status === 'running' || !!t.worker_time?.activeStarts.length)
  const sorted = [...items].sort((a,b) => active(b) - active(a) || latestWork(b) - latestWork(a))
  const more = sorted.length - 2
  return '<section class="subtasks preview"><div class="preview-heading"><h3>Subtasks · ' +
    sorted.length + '</h3><small>Latest first</small></div>' +
    sorted.slice(0, 2).map(compactSubtask).join('') +
    (more > 0 ? '<details data-parent="' + esc(sorted[0].parent_task_id) +
      '"><summary><span>View ' + more + ' more</span><span>Show less</span></summary>' +
      sorted.slice(2).map(compactSubtask).join('') + '</details>' : '') + '</section>'
}
function taskResults(tasks) {
  // Preserve the coordinator's activity ranking even if a filter hides a parent.
  const groups = new Map()
  for (const task of tasks) {
    const id = task.parent_task_id || task.id
    if (!groups.has(id)) groups.set(id, {children: []})
    const group = groups.get(id)
    if (task.parent_task_id) group.children.push(task)
    else group.parent = task
  }
  const cards = Array.from(groups, ([id, {parent, children}]) =>
    (parent ? '<div>' + taskCard(parent) : '<div class="task-context">' + parentLink(id)) +
    subtaskPreview(children) + '</div>')
  return collection(cards, 'No matching tasks. Create a task or adjust your filters.')
}
const workTypes = ['Investigation', 'Planning', 'Implementation', 'Testing', 'Review', 'Maintenance', 'Other']
function taskLabels(t) {
  return (t.work_type ? tag('Work type · ' + t.work_type) : '') +
    (t.skill_tags || []).map(skill => '<span class="tag neutral">Skill · ' + esc(skill) + '</span>').join('')
}
function labelInputs(t = {}, filtering = false) {
  return '<fieldset><legend>' + (filtering ? 'Filter labels' : 'Optional display labels') + '</legend>' +
    (filtering ? '<details><summary>Work types (any)</summary>' +
      workTypes.map(type => check('type_' + type, type, t.work_types?.includes(type))).join('') + '</details>'
      : select('work_type', 'Work type', [['', 'Unset'], ...workTypes], t.work_type)) +
    area('skill_tags', 'Skill tags' + (filtering ? ' (any)' : '') + ' · one per line, up to 8, 32 characters each',
      t.skill_tags?.join('\n')) + '</fieldset>'
}
function parseLabels(data, filtering = false) {
  data.skill_tags = data.skill_tags.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  if (filtering) {
    data.work_types = workTypes.filter(type => data['type_' + type])
    for (const type of workTypes) delete data['type_' + type]
    if (!data.work_types.length) delete data.work_types
    if (!data.skill_tags.length) delete data.skill_tags
  } else data.work_type ||= null
  return data
}
function goalProgress(g) {
  if (!g) return ''
  const notes = g.reports + (g.reports===1 ? ' worker update' : ' worker updates')
  return '<div class="goal-progress">' + goalStatus(g) +
    (g.total ? '<progress aria-label="Verified subtasks" max="'+g.total+'" value="'+g.verified+'"></progress>' +
      '<small>'+g.verified+' of '+g.total+' subtasks verified</small>' : '') +
    '<small>'+notes+'</small></div>'
}
function taskGoalPanel(g) {
  if (!g) return ''
  return '<section class="task-goal"><div class="row spread"><h3>'+menuIcon('Goals')+
    'Task goal</h3>'+button('View goal','goal-open',g.id)+'</div><strong>'+esc(g.title)+'</strong>'+
    (g.criteria && g.criteria!==g.title ? '<p>'+esc(g.criteria)+'</p>' : '')+
    goalProgress(g)+(g.note ? '<p><b>Latest note</b> · '+esc(g.note)+'</p>' : '')+'</section>'
}
function taskCard(t) {
  return (
    '<article class="task-card"><div class="task-type">' + (t.parent_task_id ? 'Subtask' : 'Main task') +
    '</div><div class="row spread task-heading"><h3>' +
    esc(t.title) +
    '</h3><div class="task-status">' + workerTimer(t) + tag(t.status) + '</div></div>' +
    row(
      time(t.updated_at) + activeSubtasks(t) +
        creator(t) +
        (t.handoff ? tag(t.handoff.status) + tag('Owner · ' + t.owner_approval.status, tones.get(t.owner_approval.status.toLowerCase())) : '') +
        (t.possibly_stalled ? tag('Possibly stalled') : '') +
        tag('Priority ' + (t.priority ?? 0), t.priority > 0 ? 'attention' : t.priority < 0 ? 'info' : 'neutral'),
    ) +
    '<div class="task-labels">' + taskLabels(t) + '</div>' +
    (t.goal ? '<div class="goal-summary"><strong>Goal</strong>'+(t.goal.title!==t.title?' · '+esc(t.goal.title):'')+goalProgress(t.goal)+'</div>' : '') +
    waitingLine(t.why_waiting) +
    '<p>' +
    esc(t.reason) +
    '</p>' +
    row(
      button('Open task', 'task', t.id) +
        check('delete', 'Select for deletion', false).replace(
          'type="checkbox"',
          'type="checkbox" value="' + esc(t.id) + '"',
        ),
    ) +
    '</article>'
  )
}
function activityCard(a) {
  const action = a.headline || (a.action === 'tool' ? 'Dashboard request completed' : a.action?.replaceAll('_', ' ')) || 'Activity recorded'
  const subject = a.subject || a.target
  const detail = a.summary || (a.action === 'tool' && !subject ? 'No further details were recorded.' : '')
  return '<article class="activity-card"><div>' +
    row(tag(a.actor_name || a.actor || 'Unknown actor') + time(a.created_at)) +
    '<h3 title="' + esc(a.action) + '">' + esc(action) + '</h3>' +
    (subject ? '<p title="' + esc(a.target) + '">' + esc(subject) + '</p>' : '') +
    (detail ? '<small>' + esc(detail) + '</small>' : '') +
    '</div>' + (a.task_id ? button('Open task', 'task', a.task_id) : '') + '</article>'
}
let feedRequest = 0, fetchingFeed = false
async function refreshFeed() {
  if (document.hidden || dlg.open || fetchingFeed || !$('#matches') ||
      !['Tasks','Activity'].includes(tab)) return
  try {
    await search(true)
  } catch {
    const status = $('#feed-status')
    if (status) status.textContent = 'Update failed · retrying'
  }
}
async function search(background = false) {
  const request = ++feedRequest
  fetchingFeed = true
  try {
    await loadFeed(request, background)
  } catch (error) {
    if (request === feedRequest) throw error
  } finally {
    if (request === feedRequest) fetchingFeed = false
  }
}
async function loadFeed(request, background) {
  const requested = cursor, requestedTab = tab
  const q = { ...filters, limit: pageSize }
  if (requested) q.cursor = requested
  if (q.date_to) q.date_to += 'T23:59:59.999Z'
  const tasks = tab === 'Tasks',
    node = $('#matches')
  if (tasks && excluded.length) q.exclude_statuses = excluded
  const data = await api('tool', {feed: true, name: tasks ? 'search_tasks' : 'search_activity', args: q})
  if (request !== feedRequest || !node.isConnected || requestedTab !== tab || requested !== cursor ||
      (background && (dlg.open || document.hidden))) return
  const count = tasks ? (data.group_count ?? data.tasks.length) : data.activity.length
  if (Number(requested) > 0 && !count) {
    cursor = String(Math.max(0,Number(requested)-pageSize))
    return search()
  }
  $('#feed-status').innerHTML = 'Live · updated ' + time(Date.now())
  if (data.metrics) {
    document.querySelectorAll('.metrics strong').forEach((el,i) => { el.textContent = data.metrics[i] })
    const questions = $('nav [data-id="Questions"] .menu-count')
    if (questions) questions.textContent = data.metrics[2] || ''
  }
  if (Number.isFinite(data.server_now)) feedClockOffset = data.server_now - Date.now()
  const snapshot = JSON.stringify({...data, server_now: undefined})
  if (background && snapshot === result && node.hasChildNodes()) return
  result = snapshot
  const selected = new Set(), expanded = new Set()
  const focus = node.contains(document.activeElement) ? document.activeElement : null
  if (background) {
    for (const el of node.querySelectorAll('[name=delete]:checked')) selected.add(el.value)
    for (const el of node.querySelectorAll('details[open]')) expanded.add(el.dataset.parent)
  }
  const total = data.group_total ?? data.total
  const noun = tasks ? ((data.group_total == null ? '' : 'main ') + (total === 1 ? 'task' : 'tasks')) : (total === 1 ? 'event' : 'events')
  $('#feed-count').textContent = total == null ? '' : total + ' matching ' + noun
  const html = tasks
    ? (q.skill_tags || q.work_types ? tag('Label filters active') : '') +
      taskResults(data.tasks) +
      (data.tasks.length ? button('Delete selected', 'bulk', '', 'danger') : '')
    : collection(data.activity.map(activityCard), 'No matching activity.')
  node.innerHTML = html + cursorControls(data.next_cursor,'page-search',requested,count)
  if (!background) return
  for (const el of node.querySelectorAll('details')) el.open = expanded.has(el.dataset.parent)
  for (const el of node.querySelectorAll('[name=delete]')) {
    if (!selected.has(el.value)) continue
    el.checked = true
    const group = el.closest('details')
    if (group) group.open = true
  }
  if (focus) {
    const target = [...node.querySelectorAll('button,input,summary')].find(el =>
      el.tagName === focus.tagName && el.dataset.cmd === focus.dataset.cmd &&
      el.dataset.id === focus.dataset.id && el.value === focus.value &&
      el.closest('details')?.dataset.parent === focus.closest('details')?.dataset.parent)
    target?.focus({preventScroll:true})
  }
}
function assignment(t = {}) {
  return (
    select('device_id', 'Device', [['', 'Choose a device'], ...devices()], t.device_id) +
    select('profile_id', 'Profile', [['', 'Choose a profile'], ...profiles()], t.profile_id) +
    '<div id="launch-fields"></div>'
  )
}
const taskCapabilities = (d,p) => state.profiles.find(x=>x.id===p)?.devices.find(x=>x.device_id===d)?.capabilities
function launchFieldsUI(c={}, existing={}) {
  const field=(key,label,values)=>c.locked?.[key] ?
    '<p>'+esc(label)+' (enforced) · '+esc(c.locked[key])+'</p>' : values?.length?
    select(key,label,[['','Default: '+String(c.defaults?.[key]??'harness default')],...values],String(existing[key]??'')):''
  return field('permission_mode','Permission mode',c.permission_modes)+
    field('approval_policy','Approval policy',c.approval_policies)+
    field('network_access','Network access',c.network_access?.map(x=>[String(x),x?'On':'Off']))+
    (c.full_access_requirement ? '<p>'+esc(c.full_access_requirement)+'</p>' : '')+
    field('web_search','Web search',c.web_search)+
    field('service_tier','Speed',c.service_tiers)+
    (c.reasoning_efforts?.length?field('reasoning_effort','Reasoning effort',c.reasoning_efforts):
      c.reasoning_effort_validation==='selected_model_inventory_at_launch'?input('reasoning_effort','Reasoning effort (validated at launch)','text',existing.reasoning_effort,false):'')+
    Object.entries(c.custom_options||{}).map(([k,v])=>select('opt_'+k,k,[['','Default: '+(c.defaults?.custom_options?.[k]??'harness default')],...v],existing.custom_options?.[k])).join('')
}
function parseLaunchUI(q){
 const custom={}
 for(const [k,v] of Object.entries(q)){
   if(k.startsWith('opt_')){if(v)custom[k.slice(4)]=v;delete q[k]}
   else if(['permission_mode','approval_policy','model','service_tier','reasoning_effort','network_access','web_search'].includes(k)&&v==='')delete q[k]
 }
 if(q.network_access!==undefined)q.network_access=q.network_access==='true'
 if(Object.keys(custom).length)q.custom_options=custom
 return q
}
function taskLaunchFields(c={}, t={}) {
  const model=c.locked?.model
    ? '<p>Enforced model · '+esc(c.locked.model)+'</p>'
    : c.models?.length
      ? select('model','Model (version and class)',[['','Default: '+(c.defaults?.model || 'harness default')],...c.models.map(id=>[id,id])],t.model)
      : input('model','Model override (default: '+(c.defaults?.model || 'harness default')+')','text',t.model,false)
  return model + launchFieldsUI(c,t.launch_options)
}
function bindAssignment(t={}) {
  const field=k=>$('#prompt [name='+k+']')
  const update=()=>{
    const auto=field('auto')?.checked && !state.settings.ask && !field('device_id').value && !field('profile_id').value
    const d=auto?state.settings.default_device:field('device_id').value
    for(const opt of field('profile_id').options){
      const status=state.profiles.find(x=>x.id===opt.value)?.devices?.find(x=>x.device_id===d)?.state
      opt.disabled=!!(d&&status&&status!=='active')
      if(opt.disabled&&opt.selected)field('profile_id').value=''
    }
    const p=auto?state.settings.default_profile:field('profile_id').value
    $('#launch-fields').innerHTML=taskLaunchFields(taskCapabilities(d,p),t)
    const defaults=state.profiles.find(x=>x.id===p)?.task_defaults || {}
    if(field('mode')){
      field('mode').options[0].textContent='Default: '+(defaults.mode || state.settings.mode)
      field('working_dir').placeholder=defaults.working_dir || '.'
      field('create_working_dir').options[0].textContent=defaults.create_working_dir?'Default: create':'Default: existing only'
    }
    if(field('priority')) field('priority').placeholder=defaults.priority ?? 0
  }
  for(const k of ['device_id','profile_id','auto']) field(k)?.addEventListener('change',update)
  update()
}
function taskCoordinatorChoices() {
  return (state.task_coordinator_choices || []).map(g => [g.id, g.name])
}
function create(parent = '') {
  const root=parent && state.tasks.find(t=>t.id===parent)
  const lead=root && (root.lead_id || root.created_by)
  const choices=taskCoordinatorChoices().filter(([id])=>!parent || id===lead || root?.members?.includes(id))
  const selected=[lead,state.settings.default_coordinator].find(id=>choices.some(([key])=>key===id)) || choices[0]?.[0]
  promptForm(
    parent ? 'New subtask' : 'New task',
    input('title', 'Title') +
      input('goal_title','Goal (defaults to the title)','text','',false) +
      area('instructions', 'Instructions', '', true) + button('Preview Dictionary','dict-preview') + '<div id="dictionaryPreview"></div>' +
      labelInputs() +
      (choices.length ? select('coordinator_id','Coordinator',choices,selected) :
        '<p role="alert">'+(parent?'Add an active coordinator to the parent task team first.':'Connect a write-enabled coordinator with task access before creating a task.')+'</p>') +
      (parent
        ? input('working_dir','Folder (empty inherits parent)','text','',false) +
          check('create_working_dir','Create missing folder',false)
        : select('mode', 'Mode', [['','Default'],'harness_default', 'plan_first']) +
          input('working_dir', 'Folder relative to device home', 'text', '', false) +
          select('create_working_dir','Create missing folder',[['','Default'],['true','Yes'],['false','No']]) +
          (state.settings.ask ? '' : check('auto', 'Use default device and profile if unspecified', true))) +
      '<p>Select a device and an active profile. ' + (parent
        ? 'Leave both blank to inherit the parent assignment and save paused.'
        : state.settings.ask ? 'Defaults are disabled.' : 'Leave both blank only when using enabled defaults.') + '</p>' +
      check('stage_only', 'Save paused without queuing', false) +
      assignment() +
      input('priority', 'Priority', 'number', '', false),
    'Create',
    async (data) => {
      const { auto, create_working_dir, ...q } = parseLaunchUI(parseLabels(data))
      q.stage_only = !!q.stage_only
      if (!q.coordinator_id) throw Error('An active coordinator is required. Refresh after adding one.')
      if (!!q.device_id !== !!q.profile_id || (!q.device_id && !parent &&
          (!auto || state.settings.ask || !state.settings.default_device || !state.settings.default_profile))) {
        $('#prompt [name=' + (q.device_id ? 'profile_id' : 'device_id') + ']').focus()
        throw new Error('Choose both a device and an active profile before saving.')
      }
      if (create_working_dir) q.create_working_dir = create_working_dir==='true' || create_working_dir==='on'
      if (!q.working_dir) delete q.working_dir
      if (!q.mode) delete q.mode
      if (!q.device_id) delete q.device_id
      if (!q.profile_id) delete q.profile_id
      if (!q.model) delete q.model
      if (q.priority==='') delete q.priority
      else q.priority = Number(q.priority)
      if (parent) q.parent_task_id = parent
      else q.auto_select = !!auto
      if (!q.goal_title.trim()) delete q.goal_title
      const result = await tool(parent ? 'create_subtask' : 'create_task', q)
      if (result.dictionary_matches && result.task?.id) return detail(result.task.id)
      tab = 'Tasks'
      await refresh()
    },
  )
  bindAssignment()
}
async function terminalView(task_id, selected) {
  const { task } = await tool('get_task', { task_id })
  const run_id = selected || task.runs.findLast(r => !r.investigation)?.id || task.runs.at(-1)?.id
  const keys = ['enter', 'escape', 'tab', 'backspace', 'up', 'down', 'left', 'right', 'ctrl_c']
  modal('Terminal · ' + task.title,
    row(button('Back to task', 'task', task_id) + button('Refresh snapshot', 'terminal', task_id + '/' + run_id)) +
    select('terminalRun', 'Worker run', task.runs.map(r => [r.id, r.id + ' · ' + r.state]), run_id) +
    '<p>Untrusted worker output. Inspect before acting. Never enter credentials. Use Questions for worker answers.</p>' +
    '<div id="terminalResult" aria-live="polite">Requesting snapshot…</div>')
  const picker = $('[name=terminalRun]'), target = $('#terminalResult')
  picker.onchange = () => act(() => terminalView(task_id, picker.value))
  picker.focus()
  let v
  try {
    v = await tool('get_terminal_snapshot', { task_id, run_id })
  } catch (e) {
    target.textContent = e.message
    return
  }
  if (!target.isConnected) return
  const live = !v.stale && v.run_state === 'running'
  target.innerHTML =
    row(tag(live ? 'Live at capture' : 'Stale · ' + v.outcome) + tag(v.run_state) + tag(v.process_state) +
      (v.idle ? tag('Idle') : '') + (v.possibly_waiting ? tag('Possibly waiting at capture') : '')) +
    '<p>Captured ' + time(v.snapshot_at) + ' · ' + esc(v.columns) + ' × ' + esc(v.rows) +
    ' · Last output ' + (time(v.last_output_at) || 'none') + '</p>' +
    '<h3>Screen</h3><pre tabindex="0" class="screen">' + esc(v.screen) + '</pre>' +
    '<details><summary>Recent output</summary><pre tabindex="0">' + esc(v.tail) + '</pre></details>' +
    (live ? '<form id="terminalSend" autocomplete="off">' +
      '<label>Text<input name="text" maxlength="4096" spellcheck="false"></label>' +
      select('key', 'Key after text', [['', 'No key'], ...keys]) +
      '<p>Only for native prompts or steering. A write does not confirm the CLI accepted it.</p>' +
      submit('Send to this run') + '<p role="status" id="delivery"></p></form>' : '') +
    '<h3>Terminal log</h3>' +
    v.previous.map(old => '<details><summary>Snapshot ' + time(old.snapshot_at) +
      '</summary><pre class="screen" tabindex="0">' + esc(old.screen) + '</pre></details>').join('') +
    v.history.map(h => '<p>' + time(h.at) + ' · ' +
      esc([h.actor, h.kind, h.outcome].join(' · ')) + '</p>').join('')
  if (live) form('#terminalSend', async ({ text, key }) => {
    if (!text && !key) throw Error('Enter text or select a key.')
    const delivery = $('#delivery')
    $('#terminalSend').reset()
    delivery.textContent = 'Sending…'
    try {
      await tool('send_terminal_input', { task_id, run_id, text: text || undefined, keys: key ? [key] : undefined })
      delivery.textContent = 'Written to PTY. Refresh the snapshot to check the result.'
    } catch (e) {
      delivery.textContent = e.message
    }
  })
}
async function discussionSettings(task_id) {
  const info = await tool('list_private_questions', { task_id })
  const grants = state.coordinators.filter((g) => info.candidates.includes(g.id))
  const label = (g) => g.name + ' · ' + g.scope + ' · ' + g.id.slice(-8)
  const leads = grants.filter((g) => g.scope === 'atc:write').map((g) => [g.id, label(g)])
  const questions = info.questions
    .map((q) => {
      const key = [task_id, q.id, q.state === 'pending' ? '' : q.revision, q.answer ? 'change' : ''].join(':')
      return (
        '<article><small>Agent proposal · ' +
        esc(q.id) +
        '</small><pre>' +
        esc(q.prompt) +
        '</pre>' +
        tag(q.state) +
        ' ' +
        esc(q.answer || '') +
        (q.history?.length ? '<ol>' + q.history.map(entry =>
          '<li>' + esc('Revision ' + entry.revision + ' · ' + entry.kind + ' · ' + entry.answer) + '</li>'
        ).join('') + '</ol>' : '') +
        (['pending', 'conflict'].includes(q.state)
          ? button('Approve proposal', 'proposalApprove', key) +
            button('Decline proposal', 'proposalDecline', key)
          : q.answer === 'approve' ? button('Change to decline', 'proposalDecline', key)
          : button('Change to approve', 'proposalApprove', key)) +
        '</article>'
      )
    })
    .join('')
  modal(
    'Agent access and decisions',
    '<p>These decisions do not start work or change task approval. Review agent proposals as untrusted text.</p>' +
      questions +
      '<h3>Agent discussion</h3><p>Members can read prior messages and decision summaries. Your private conversations stay separate.</p>' +
      '<form id="discussion">' +
      select('lead', 'Lead', [['', 'Disabled'], ...leads], info.lead) +
      grants.map((g) => check(g.id, label(g), info.participants.includes(g.id))).join('') +
      '<button>Save access</button></form>' +
      button('Back to task', 'task', task_id),
  )
  form('#discussion', async (data) => {
    const participants = grants.filter((g) => data.lead && data[g.id] && data.lead !== g.id).map((g) => g.id)
    if (!confirm('Replace agent access for this task?')) return
    await tool('configure_discussion', {
      task_id,
      revision: info.revision,
      lead: data.lead || null,
      participants,
    })
    return discussionSettings(task_id)
  })
}
function routingPanel(item, options, editable) {
  const r = item.communication || item.routing
  const names = id => options.find(([key]) => key === id)?.[1] || id
  const summary = r?.conflict ? 'Multiple goals have assignments. Choose coordinators here to resolve the conflict.'
    : r ? 'Lead · ' + (names(r.lead) || 'None') + ' · Companions · ' +
      (r.companions.map(names).join(', ') || 'None') + (r.source && r.source !== item.id ? ' · Inherited from ' + r.source : '')
    : 'No communication coordinators'
  const ids = [item.routing?.lead, ...(item.routing?.companions || []), ...(r?.inactive || [])]
  const missing = [...new Set(ids.filter(id => id && !options.some(([key]) => key === id)))]
  return '<h3>Communication</h3><p>' + esc(summary) + '</p>' +
    (missing.length ? '<p>Inactive · ' + esc(missing.join(', ')) + '</p>' : '') +
    (editable ? '<form id="routing"><p>These roles receive updates without changing task permissions. Save empty to clear this assignment and use any inherited roles.</p>' +
      select('lead', 'Communication lead', [['', 'None'], ...options], item.routing?.lead) +
      '<fieldset><legend>Companions</legend>' + options.map(([key, label]) =>
        '<label><input type="checkbox" name="companion_' + esc(key) + '"' +
        (item.routing?.companions.includes(key) ? ' checked' : '') + '>' + esc(label) + '</label>').join('') +
      '</fieldset>' + submit('Save coordinators') + '</form>' : '')
}
function bindRouting(name, target, refresh) {
  if (!$('#routing')) return
  form('#routing', async data => {
    const companions = Object.keys(data).filter(k => k.startsWith('companion_')).map(k => k.slice(10))
    if (companions.includes(data.lead)) throw Error('Choose different coordinators for lead and companion.')
    await tool(name, { ...target, lead: data.lead || null, companions })
    await refresh()
  })
}
function choiceText(value) {
  const parts = value.split(' | ')
  if (parts.length !== 3 || !parts[1].startsWith('Project impact: ') || !parts[2].startsWith('Maintenance: '))
    return esc(value)
  return (
    '<strong>' +
    esc(parts[0]) +
    '</strong><span>' +
    esc(parts[1]) +
    '</span><span>' +
    esc(parts[2]) +
    '</span>'
  )
}
function workQuestion(q, i) {
  const title = i + 1 + '. ' + q.text + (q.required ? ' (required)' : ' (optional)')
  if (!q.options.length) return input(q.id, title, 'text', q.answer, false)
  const saved = q.options.indexOf(q.answer)
  const custom = !!q.answer && saved < 0
  const radio = (value, label, checked) =>
    '<label class="work-choice"><input type="radio" name="' +
    esc(q.id) +
    '" value="' +
    value +
    '"' +
    (checked ? ' checked' : '') +
    '><span>' +
    label +
    '</span></label>'
  return (
    '<fieldset class="work-question"><legend>' +
    esc(title) +
    '</legend>' +
    q.options.map((v, index) => radio(index, choiceText(v), saved === index)).join('') +
    radio('custom', 'Write my own answer', custom) +
    '<div class="custom-answer"' +
    (custom ? '' : ' hidden') +
    '>' +
    area('custom_' + q.id, 'Your answer', custom ? q.answer : '') +
    '</div>' +
    (!q.answer ? '<button type="button" class="clear-choice">Clear selection</button>' : '') +
    '</fieldset>'
  )
}
function bindWorkQuestions() {
  for (const group of document.querySelectorAll('#answers .work-question')) {
    const custom = group.querySelector('.custom-answer')
    const field = custom.querySelector('textarea')
    const clear = group.querySelector('.clear-choice')
    const sync = () => {
      const selected = group.querySelector(':checked')
      custom.hidden = selected?.value !== 'custom'
      field.disabled = custom.hidden
      field.required = !custom.hidden
      field.setCustomValidity(
        !custom.hidden && !field.value.trim() ? 'Enter your answer or choose another option.' : '',
      )
      if (clear) clear.disabled = !selected
    }
    group.onchange = sync
    field.oninput = sync
    if (clear)
      clear.onclick = () => {
        group.querySelector(':checked').checked = false
        sync()
        group.querySelector('input').focus()
      }
    sync()
  }
}
function workAnswers(batch, data) {
  return batch.questions.flatMap((q) => {
    const value = data[q.id]
    if (value === undefined) return []
    const answer = !q.options.length
      ? value.trim()
      : value === 'custom'
        ? data['custom_' + q.id].trim()
        : q.options[Number(value)]
    return answer && answer !== q.answer ? [{ question_id: q.id, answer }] : []
  })
}
function activeSubtasks(t) {
  return t.has_active_subtasks ? tag('Active subtask work', 'info') : ''
}
function watchProgress(t, initial) {
  const panel = $('#progressPage'), badge = $('#activeSubtasks')
  let before, timer, version = 0, previous
  function render(page) {
    const snapshot = JSON.stringify([before, page])
    if (snapshot === previous) return
    previous = snapshot
    const focus = panel.contains(document.activeElement) && document.activeElement.dataset.id
    panel.innerHTML = page.events.map(p =>
      '<article>' + row((p.source_task_id === t.id ? '' :
        button('Subtask · ' + p.subtask_title, 'task', p.source_task_id)) +
        tag(p.kind) + time(p.created_at) +
        (p.source_task_id === t.id && t.resume_checkpoint?.worker_reported?.progress_id === p.id
          ? tag('Worker-reported result') : '')) +
      '<pre>' + esc(p.body) + '</pre>' + esc(p.file_paths?.join(', ')) + '</article>'
    ).join('') +
      (before ? '<button type="button" data-id="latest">Latest progress</button>' : '') +
      (page.next_cursor ? '<button type="button" data-id="older">Older progress</button>' : '')
    for (const btn of panel.querySelectorAll('button:not([data-cmd])'))
      btn.onclick = () => load(btn.dataset.id === 'older' ? page.next_cursor : undefined)
    if (focus) ([...panel.querySelectorAll('button')].find(b => b.dataset.id === focus) || panel).focus({preventScroll:true})
  }
  function schedule() {
    timer = setTimeout(() => load(before), 10000)
  }
  async function load(cursor) {
    clearTimeout(timer)
    if (!panel.isConnected || !dlg.open) return
    const request = ++version
    try {
      const data = await tool('get_task', {task_id:t.id, timeline_only:true, timeline_before:cursor})
      if (!panel.isConnected || request !== version) return
      before = cursor
      badge.innerHTML = activeSubtasks(data)
      const box = $('#taskGoal'), html = taskGoalPanel(data.goal)
      if (box && box.innerHTML !== html && !box.contains(document.activeElement)) box.innerHTML = html
      render(data.timeline)
    } catch {
      if (!panel.isConnected || request !== version) return
      previous = undefined
      badge.replaceChildren()
      panel.textContent = 'Progress unavailable. Retrying…'
    }
    schedule()
  }
  render(initial)
  schedule()
}

async function detail(id) {
  const { task: t, subtasks, timeline, goal, dictionary_matches } = await tool('get_task', { task_id: id })
  const closed = ['cancelled', 'verified_complete'].includes(t.status),
    waiting = t.status === 'waiting_for_answers',
    running = t.status === 'running'
  const b = t.batches.at(-1)
  const lead = t.handoff || t.lead_id === 'owner' || t.owner_can_manage
  const open = !closed && t.status !== 'complete_unverified'
  const stage = t.escalation?.stage
  const canAnswer = waiting && !!b && lead && (!stage || stage === 'relay')
  const options = (t.eligible || []).map(g=>[g.id,coordinatorName(g.id)])
  const picker = (name, label, choices) =>
    choices.length
      ? '<form id="' + name + '">' + select('coordinator_id', label, choices) + submit(label) + '</form>'
      : ''
  const team = t.handoff ? '' :
    routingPanel(t, options, open) +
    (open && (t.communication?.lead || t.communication?.companions.length)
      ? '<form id="coordNote">' + area('text', 'Update for communication coordinators', '', true) + submit('Send update') + '</form>' : '') +
    '<h3>Task team</h3><p>Lead · ' +
    esc(coordinatorName(t.lead_id)) +
    '</p><p>Members · ' +
    esc((t.members || []).map(coordinatorName).join(', ') || 'None') +
    '</p>' +
    (t.parent_task_id ? '<p>Responsible · ' + esc(coordinatorName(t.delegate_id || t.lead_id)) + '</p>' : '') +
    (open && !t.parent_task_id
      ? picker(
          'replace_lead',
          'Change lead',
          [['owner', 'Owner'], ...options].filter(([id]) => id !== t.lead_id),
        )
      : '') +
    (open && lead
      ? t.parent_task_id
        ? picker('delegate_subtask', 'Assign coordinator', [
            ['owner', 'Owner'],
            ...options.filter(([id]) => t.members.includes(id)),
          ])
        : picker(
            'addMember',
            'Add member',
            options.filter(([id]) => !t.members.includes(id)),
          ) + picker('removeMember', 'Remove member', t.members)
      : '') +
    (stage
      ? '<p>Waiting for ' +
        esc({ owner: 'your reply', lead: 'lead review', relay: 'lead to relay your reply' }[stage]) +
        '</p>'
      : '') +
    (waiting && b && !canAnswer ? b.questions.map((q) => '<p>' + esc(q.text) + '</p>' +
      (q.options.length ? '<ul class="work-options">' + q.options.map(v => '<li>' + choiceText(v) + '</li>').join('') + '</ul>' : '')).join('') : '') +
    (open && (stage === 'owner' || (lead && waiting && (!stage || stage === 'lead')))
      ? '<form id="discussion">' +
        select(
          'kind',
          'Action',
          [
            ...(lead && waiting && (!stage || stage === 'lead')
              ? [['ask_owner', 'Request owner input']]
              : []),
            ...(stage === 'owner' ? [['owner_reply', 'Reply to lead']] : []),
          ],
          stage === 'owner' ? 'owner_reply' : 'ask_owner',
        ) +
        area('text', 'Message', '', true) +
        submit('Send') +
        '</form>'
      : '') +
    (t.team_history || [])
      .slice()
      .reverse()
      .map(
        (m) =>
          '<article>' +
          tag(m.kind) +
          ' ' +
          esc(m.actor) +
          (m.to ? ' → ' + esc(m.to) : '') +
          time(m.created_at) +
          '<pre>' +
          esc(m.body) +
          '</pre></article>',
      )
      .join('')
  let controls = button('Refresh', 'task', id) + button('Agent access and decisions', 'discussion', id)
  if (open && !t.handoff) controls += button(dictionary_matches ? 'Review Dictionary (' + dictionary_matches + ')' : 'Review Dictionary','dict-review',id)
  if (open && !stage) controls +=
    '<details><summary>Edit title, description and labels</summary><form id="editMetadata">' +
    '<p>Display only. Worker instructions, approvals and running work stay unchanged.</p>' +
    input('title', 'Title (up to 256 characters)', 'text', t.title) +
    area('description', 'Description (up to 4000 characters)', t.description) + button('Preview Dictionary','dict-preview') + '<div id="dictionaryPreview"></div>' +
    labelInputs(t) + submit('Save display changes') + '</form></details>'
  if (t.replacement) controls += '<button type="button" id="replaceWorker">Replace worker</button>'
  else if (open && !t.handoff && running)
    controls += '<p>To replace this worker, ' + (lead ? 'select Interrupt' : 'ask the responsible coordinator to select Interrupt') +
      ', wait for confirmed exit, then refresh and select Replace worker.</p>'
  else if (open && t.status === 'paused' && !t.staged && t.runs.length)
    controls += '<p>Replacement unavailable. Check approvals and wait for confirmed exit. Offline status cannot confirm a stop.</p>'
  if (open && !stage && !t.handoff && !t.parent_task_id) controls += button('Add subtask', 'sub', id)
  if (open && lead && !stage) {
    if (!t.handoff) controls += button('Priority', 'priority', id)
    if (!t.handoff && !running && !waiting) controls += button('Assign', 'assign', id)
    if (t.status === 'worker_reported_complete' || ((t.status === 'unassigned' || (t.staged && t.status === 'paused')) && !t.runs.length && subtasks.length))
      controls += button('Mark complete, unverified', 'mark_complete_unverified', id)

    if (running) controls += '<button type="button" id="interruptRun">Interrupt</button>'
    if (!t.staged && ['failed', 'paused'].includes(t.status))
      controls += button('Retry', 'retry_task', id) + button('Resume', 'resume_task', id)
    if (!t.handoff && t.runs.length && !waiting)
      controls += button('Send input', 'send', id) + button('Investigate', 'investigate_task', id)
    controls += button('Cancel task', 'cancel_task', id, 'danger')
  }
  if (t.status === 'complete_unverified') controls += button('Verify completion','mark_verified_complete',id)
  if (t.handoff) {
    const a = t.owner_approval,
      h = t.handoff
    controls +=
      '<h3>Coordinator assignment · ' +
      tag(h.status) +
      '</h3><p>' +
      esc(h.from_name) +
      ' → ' +
      esc(h.to_name) +
      '</p><p>Owner approval · ' +
      tag(a.status) +
      ' ' +
      esc(a.at || '') +
      '</p><pre>' +
      esc(JSON.stringify(a.scope, null, 2)) +
      '</pre>'
    if (a.status === 'Approved' && h.worker && !closed && !running && !waiting && t.status !== 'queued')
      controls += button('Assign approved worker', 'approvedWorker', id)
    if (!h.worker) controls += '<p>Coordinator only. No worker proposed.</p>'
    if (a.status !== 'Approved') controls += '<p>Draft only. Execution is blocked.</p>'
    if (!closed && !running && h.status === 'accepted' && t.status !== 'queued')
      controls +=
        button('Approve scope', 'Approved', id + ':' + a.token) +
        button('Decline scope', 'Declined', id + ':' + a.token)
  }
  if (t.runs.length)
    controls += button('Terminal', 'terminal', id) + button('Request local log', 'request_logs', id)
  modal(
    t.title,
    row(tag(t.status) + '<span id="activeSubtasks">' + activeSubtasks(t) + '</span>' + time(t.updated_at) + creator(t)) +
      taskLabels(t) +
      '<div id="taskGoal">' + taskGoalPanel(goal) + '</div>' +
      (t.description ? '<h3>Description</h3><pre>' + esc(t.description) + '</pre>' : '') +
      (t.metadata_history?.length ? '<details><summary>Display edit history</summary>' +
        t.metadata_history.map(e => row('Revision ' + esc(e.revision) + ' · ' + esc(e.actor) +
          ' · ' + esc(e.fields.join(', ')) + time(e.timestamp))).join('') + '</details>' : '') +
      '<h3>Worker instructions</h3><p>' + esc(t.launch_title ?? t.title) + '</p><p>' +
      esc(t.instructions) +
      '</p><p>Folder · ' +
      esc(t.working_dir) + (t.create_working_dir ? ' (create if missing)' : '') +
      '</p><small>' +
      esc(t.id) +
      '</small><p>' +
      esc(t.reason) +
      '</p>' +
      waitingLine(t.why_waiting) + checkpointPanel(t.resume_checkpoint) +
      team + (canAnswer
        ? '<form id="answers"><h3>Round ' +
          b.round +
          '</h3>' +
          b.questions
            .map((q, i) => {
              if (b.kind === 'questions') return workQuestion(q, i)
              const title = i + 1 + '. ' + q.text + (q.required ? ' *' : '')
              return q.options.length
                ? select(q.id, title, [['', 'Choose'], ...q.options], q.answer)
                : input(q.id, title, 'text', q.answer, false)
            })
            .join('') +
          (b.kind === 'plan_approval' ? '' : check('proceed', 'Proceed with partial answers', false)) +
          submit('Save answers') +
          '</form>'
        : '') +
      row(controls) +
      (t.parent_task_id
        ? row(tag('Subtask') + parentLink(t.parent_task_id))
        : subtaskSection(subtasks, (s) => row(button(s.title, 'task', s.id) + tag(s.status) + taskLabels(s)))) +
      t.batches
        .filter((x) => ['answered','superseded'].includes(x.state))
        .map(
          (batch) =>
            '<details><summary>' + (batch.state === 'superseded' ? 'Superseded questions' : 'Answers') + ' · ' +
            batch.round +
            '</summary>' +
            batch.questions
              .map((q) => '<p>' + esc(q.text) + ' — ' + esc(q.answer || 'Skipped') + '</p>')
              .join('') +
            '</details>',
        )
        .join('') +
      '<h3 id="progressTitle">Progress</h3><section id="progressPage" tabindex="-1" aria-labelledby="progressTitle"></section>' +
      '<h3>Requested harness options</h3><pre>' + esc(JSON.stringify(t.launch_options||{},null,2)) + '</pre>' +
      (t.replacements || []).map(x => '<article><h3>Worker replaced</h3>' + time(x.at) +
        '<p>' + esc(x.actor + ' replaced ' + x.run_id + ' with ' + x.device_id + ' / ' + x.profile_id + ' in ' + x.working_dir) +
        '</p>' + (x.note ? '<p>Human note · untrusted text</p><pre>' + esc(x.note) + '</pre>' : '') + '</article>').join('') +
      '<h3>Run history</h3>' +
      t.runs
        .map(
          (r) =>
            '<p>' +
            esc(
              [r.id, r.replaced ? 'replaced' : r.state, r.model_used, r.telemetry_note, r.version, r.reason].filter(Boolean).join(' · '),
            ) +
            '</p><pre>' + esc(JSON.stringify({requested:r.requested_options,applied:r.applied_options||r.effective_options,source:r.option_sources,reported:r.reported_options},null,2)) + '</pre>',
        )
        .join(''),
  )
  watchProgress(t, timeline || { events: (t.progress || []).slice().reverse().map(p => ({ ...p, source_task_id:id })) })
  if ($('#interruptRun')) bind('#interruptRun', async () => {
    const run = t.runs.findLast(r => !r.investigation)
    if (!run || !confirm('Interrupt this run?')) return
    await tool('interrupt_task', { task_id: id, run_id: run.id })
    await detail(id)
  })
  if ($('#replaceWorker')) bind('#replaceWorker', () => {
    promptForm('Replace worker',
      '<p>Start a fresh attempt with the original instructions. Pending ordinary questions will be superseded. Blank options keep existing task overrides.</p>' +
      assignment(t) +
      input('working_dir', 'Folder relative to device home', 'text', t.working_dir || '.') +
      check('create_working_dir', 'Create missing folder', t.create_working_dir) +
      area('handoff_note', 'Optional human note · last step or remaining work (1000 characters, never sent to worker)'),
      'Replace and start', async data => {
        if (!data.device_id || !data.profile_id) throw Error('Choose both a device and a profile.')
        await tool('replace_worker', { task_id: id, ...t.replacement, ...parseLaunchUI(data),
          create_working_dir: data.create_working_dir === 'on' })
        await detail(id)
      })
    bindAssignment(t)
    $('#prompt [name=handoff_note]').maxLength = 1000
    $('#prompt [name=device_id]').focus()
  })
  if ($('#editMetadata')) form('#editMetadata', async data => {
    await tool('edit_task_metadata', { task_id: id, metadata_revision: t.metadata_revision ?? 0,
      ...parseLabels(data) })
    await refresh()
    await detail(id)
  })
  bindRouting('set_task_routing', { task_id: id }, () => detail(id))
  if ($('#coordNote')) form('#coordNote', async data => {
    await tool('post_coordination_update', { task_id: id, ...data })
    await detail(id)
  })
  for (const action of ['replace_lead', 'delegate_subtask', 'addMember', 'removeMember', 'discussion']) {
    if (!$('#' + action)) continue
    form('#' + action, async (data) => {
      let name = action
      if (action.endsWith('Member')) {
        name = 'set_member'
        data.enabled = action === 'addMember'
      } else if (action === 'discussion') {
        name = data.kind === 'owner_reply' ? 'owner_reply' : 'post_message'
        if (name === 'owner_reply') delete data.kind
      } else if (action === 'replace_lead' && !confirm('Transfer task leadership?')) return
      await tool(name, { task_id: id, ...data })
      await detail(id)
    })
  }
  if (canAnswer && b.kind === 'questions') bindWorkQuestions()
  if (canAnswer)
    form('#answers', async (data) => {
      const ordinary = b.kind === 'questions'
      const answers = ordinary
        ? workAnswers(b, data)
        : b.questions.filter((q) => data[q.id]).map((q) => ({ question_id: q.id, answer: data[q.id] }))
      if (ordinary && !answers.length && !data.proceed) throw Error('Enter or change an answer before saving.')
      await tool('answer_questions', { task_id: id, answers, proceed: !!data.proceed,
        ...(ordinary ? { batch_id: b.id } : {}) })
      await detail(id)
    })
}
const scopeText = (scope) => scope === 'atc:write' ? 'Full task control' : scope === 'atc:read' ? 'Read-only' : 'Read-only or full at consent'
const clientDetails = (c) => {
  const scope = c.scope
  const steps = 'Use the MCP server URL in the coordinator app. Paste the Client ID, leave Client Secret blank, and use ' +
    scope + ' if asked for a scope. Start authorization, sign in to ATC, and approve only if the exact callback matches.'
  const fields = [
    ['Client ID', c.client_id || c.id], ['MCP server URL', c.resource || location.origin + '/mcp'],
    ['Scope', scope], ...c.redirect_uris.map((x, i) => ['Redirect URI ' + (i + 1), x]),
    ['Next steps', steps],
  ]
  modal('Coordinator connection details', fields.map(([label, value], i) =>
    '<p><strong>' + esc(label) + '</strong><br><code id="client-value-' + i + '">' + esc(value) +
    '</code> <button type="button" id="client-copy-' + i + '">Copy ' + esc(label) + '</button></p>').join(''))
  fields.forEach(([label, value], i) => bind('#client-copy-' + i, async () => {
    await navigator.clipboard.writeText(value)
    $('#client-copy-' + i).textContent = 'Copied ' + label
  }))
}
function coordinatorPage(node, s) {
  node.innerHTML =
    button('Add coordinator', 'coordinator-add', '', 'primary') +
    '<p>Use this for coordinator apps that ask for a Client ID. Apps that support automatic OAuth registration can connect directly to <code>' +
    esc(location.origin + '/mcp') + '</code>.</p><h2>Registered clients</h2>' +
    localCollection('Clients',(s.clients || []).filter(c => c.status !== 'Revoked'),c => card(c.name,
      row(tag(c.kind === 'manual' ? 'Manual' : 'Dynamic') + tag(c.status) + tag(scopeText(c.scope))) +
      '<p>Scope: <code>' + esc(c.scope) + '</code><br>Client ID: <code>' + esc(c.id) +
      '</code><br>Created: ' + (time(c.created_at) || 'Not recorded') +
      '<br>Last seen: ' + (time(c.last_seen) || 'Never') + '</p>',
      (c.kind === 'manual' ? button('Connection details','coordinator-details',c.id) : '') +
      button('Rename', 'coordinator-rename', c.id) + button('Revoke client', 'coordinator-revoke', c.id, 'danger')
    ), 'No registered clients.', true) +
    '<h2>Authorized connections</h2>' +
    localCollection('Connections',s.coordinators.filter(g => !g.revoked),g => card(g.name,
      row(tag(scopeText(g.scope)) + tag(g.expires < Date.now() ? 'Expired' : 'Connected')) +
      '<p>Authorized: ' + time(g.created_at) + '<br>Last seen: ' + (time(g.last_seen) || 'Never') + '</p>',
      button('Permissions','access-rules',g.id) + button('Revoke connection', 'revoke', g.id, 'danger')
    ), 'No authorized connections.', true)
}
const bools = {
  ask: 'Ask me before assignment',
  ignore_limits: 'Ignore preemptive limit warnings',
  retry_once: 'Retry once after a pre-work launch or network failure',
  include_logs: 'Include local logs on completion or cancellation',
  backup_daily: 'Create a daily backup',
  updates: 'Check daily for releases when a repository is configured',
}
const numbers = {
  concurrency: 'Concurrent runs per device and harness (0 unlimited)',
  stall_minutes: 'Minutes without progress before a stall warning',
  delivery_minutes: 'Minutes before an undelivered message warning',
  retention: 'Automatic backups to retain',
  delete_days: 'Delete final task history after days (0 disabled)',
}
function settingsPage(node, s) {
  node.innerHTML =
    '<p>Version ' +
    esc(state.version) +
    ' · Port and backup folder are configured at setup.</p><div class="grid"><form id="settings" class="panel"><h2>Work and storage</h2>' +
    select('mode', 'Default mode', ['harness_default', 'plan_first'], s.mode) +
    select('default_device', 'Default device', [['', 'None'], ...devices()], s.default_device) +
    select('default_profile', 'Default profile', [['', 'None'], ...profiles()], s.default_profile) +
    select('default_coordinator', 'Default task coordinator', [['', 'Automatic · most recently active'], ...taskCoordinatorChoices()], s.default_coordinator) +
    input('timezone', 'Time zone', 'text', s.timezone) +
    Object.entries(numbers)
      .map(([k, v]) => input(k, v, 'number', s[k]))
      .join('') +
    Object.entries(bools)
      .map(([k, v]) => check(k, v, s[k]))
      .join('') +
    submit('Save settings') +
    '</form><section class="panel"><h2>Account security</h2>' +
    row(
      button('Change password', 'password') +
        button('Replace authenticator', 'totp'),
    ) +
    '<p>Keep a secure copy of your authenticator setup before replacing it.</p></section></div>'
  form('#settings', async (data) => {
    const settings = { ...s, ...data }
    for (const k in numbers) settings[k] = Number(data[k])
    for (const k in bools) settings[k] = !!data[k]
    await api('settings', { settings })
    await refresh()
  })
}
function protectedAction(title, fn) {
  promptForm(
    title,
    '<p>Enter a fresh code from your authenticator to continue.</p>' + otp(),
    'Confirm with code',
    (data) => fn(data),
  )
}
function profileDefaultsUI(p) {
  const task=p.task_defaults || {}, launch=p.launch_defaults || {}
  const config=state.profiles.find(x=>x.id===p.id)?.profile_options || {}
  return '<fieldset><legend>Worker and task defaults</legend>'+
    select('model_policy','Model selection',[
      ['default','Allow overrides'],['skip','Skip the model question, allow overrides'],
      ['enforce','Enforce model and configured speed and effort'],
    ],p.model_policy || 'default')+
    check('strict_verification','Require reported values for every selected model, speed and effort',p.strict_verification)+
    area('trusted_agents','Trusted AGENTS.md SHA-256 by home-relative folder (JSON, use . for home)',p.trusted_agents?JSON.stringify(p.trusted_agents):'')+
    '<fieldset><legend>Allow edits to future model, speed and effort defaults</legend>'+
    '<p>Only on unlocked profiles. No task permissions change.</p>'+
    (state.coordinators || []).filter(g=>!g.revoked && g.scope==='atc:write' && g.expires>Date.now())
      .map(g=>check('editor_'+g.id,g.name+' · '+g.id,p.default_editors?.includes(g.id))).join('')+
    '</fieldset>'+
    input('model','Exact model ID including version and class','text',launch.model,false)+
    launchFieldsUI({...config,custom_options:{}},launch)+
    (p.kind==='custom'||!p.kind?area('custom_defaults','Default custom choices (JSON object)',launch.custom_options?JSON.stringify(launch.custom_options):''):'')+
    select('mode','Task mode',[['','Use owner setting'],'harness_default','plan_first'],task.mode)+
    input('priority','Priority','number',task.priority,false)+
    input('working_dir','Home-relative folder','text',task.working_dir,false)+
    check('create_working_dir','Create missing folder',task.create_working_dir)+
    '<p>Task overrides take precedence over device and profile defaults. Enforced values apply to all workers.</p></fieldset>'
}
function readProfileDefaults(data){
  if(data.trusted_agents?.trim()) data.trusted_agents=JSON.parse(data.trusted_agents)
  else delete data.trusted_agents
  const editors=Object.keys(data).filter(k=>k.startsWith('editor_'))
  if(editors.length) data.default_editors=editors.map(k=>k.slice(7))
  for(const k of editors) delete data[k]
  if(data.strict_verification) data.strict_verification=true
  const launch={},task={}
  for(const key of ['model','reasoning_effort','service_tier','network_access','web_search','permission_mode','approval_policy']){
    if(data[key]) launch[key]=data[key]
    delete data[key]
  }
  if(data.custom_defaults?.trim()) launch.custom_options=JSON.parse(data.custom_defaults)
  delete data.custom_defaults
  for(const key of ['mode','working_dir','priority','create_working_dir']){
    if(data[key]) task[key]=key==='priority'?Number(data[key]):key==='create_working_dir'?true:data[key]
    delete data[key]
  }
  data.task_defaults=task
  data.launch_defaults=parseLaunchUI(launch)
}
function profileView(p) {
  const d=p.launch_defaults || {}, t=p.task_defaults || {}, c=p.capabilities || {}
  const format=value=>typeof value==='boolean' ? (value ? 'Yes' : 'No') :
    (value == null || value === '' ? 'Not set' : value)
  const info=(label,value)=>'<dt><strong>'+esc(label)+'</strong></dt><dd>'+esc(format(value))+'</dd>'
  const status={active:'Latest version applied',pending_reload:'Pending reload',pending_activation:'Pending activation'}
  const fields=[
    ['Status',p.disabled ? 'Disabled' : 'Enabled'],['Version',p.version],['Harness',p.kind],
    ['Default model',d.model],['Service tier',d.service_tier],['Reasoning effort',d.reasoning_effort],
    ['Task mode',t.mode],['Model selection policy',p.model_policy],
    ['Strict model verification',p.strict_verification],
    ['Approval policy',d.approval_policy],['Permission mode',d.permission_mode],
    ['Network access',d.network_access],['Web search',d.web_search],
    ['Worker bridge',c.bridge_tools],['Resume supported',c.resume]
  ]
  const devices=(p.devices || []).map(d=>{
    const label=(state.devices || []).find(x=>x.id===d.device_id)?.name || 'Device'
    return '<li><strong>'+esc(label)+'</strong> · '+esc(status[d.state] || 'Unknown')+
      (d.version?' · <code>'+esc(d.version)+'</code>':'')+'</li>'
  }).join('')
  modal('View profile · '+p.name,
    '<p>Read-only. These are the profile defaults, not proof of the settings used on a specific run. Open Edit to see protected launch configuration or make changes.</p>'+
    '<dl>'+fields.map(([label,value])=>info(label,value)).join('')+'</dl>'+
    '<h3>Devices</h3>'+(devices?'<ul>'+devices+'</ul>':'<p>No devices.</p>'))
}
function profileForm(p = {}) {
  const lines = (k) => (p[k] || []).join('\n')
  const args = (p.args || []).map((v) => input('argument', 'Argument', 'text', v, false)).join('')
  const field = (list, label, k) =>
    '<fieldset><legend>' +
    label +
    '</legend><div id="' +
    k +
    '">' +
    list +
    '</div>' +
    button('Add argument', 'add_arg', k) +
    button('Remove last', 'remove_arg', k) +
    '</fieldset>'
  promptForm(
    'Profile',
    input('name', 'Name', 'text', p.name) +
      input('executable', 'Executable', 'text', p.executable) +
      '<p>Each argument is passed separately. Use {prompt}, {model}, {working_dir}, {session_id} or {bridge} where needed. Never enter secrets. Only activate commands you trust.</p>' +
      field(args, 'Launch arguments', 'launch_args') +
      field(
        (p.resume || []).map((v) => input('argument', 'Argument', 'text', v, false)).join(''),
        'Resume arguments',
        'resume_args',
      ) +
      area('env', 'Environment variable names, one per line', lines('env')) +
      area('models', 'Advertised model IDs, one per line', lines('models')) +
      profileDefaultsUI(p) +
      (p.id && p.kind === 'official_codex' ? check('reload_when_idle','Reload these model settings once this device is idle',false) + '<p>Changes to commands, permissions, or trusted files still require manual activation.</p>' : '') +
      (p.adapter === 'custom' || !p.adapter ? area('option_choices', 'Optional fixed argument choices (JSON); place {options} in the argument list',p.option_choices ? JSON.stringify(p.option_choices,null,2) : '') : '') +
      area('limit_patterns', 'Limit markers, one per line', lines('limit_patterns')) +
      select('interrupt', 'Interrupt signal', ['SIGINT', 'SIGTERM'], p.interrupt) +
      select('adapter', 'Question adapter', ['custom', 'codex', 'claude'], p.adapter) +
      select('plan_mode', 'Plan mode', ['emulated', 'native', 'none'], p.plan_mode) +
      check('bridge', 'Use worker bridge', p.bridge),
    'Review and save',
    (data) => {
      const reloadWhenIdle = !!data.reload_when_idle
      delete data.reload_when_idle
      readProfileDefaults(data)
      delete data.argument
      if (data.option_choices?.trim()) data.option_choices=JSON.parse(data.option_choices)
      else delete data.option_choices
      data.bridge = !!data.bridge
      for (const k of ['env', 'models', 'limit_patterns'])
        data[k] = data[k]
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
      const entries = (id) => Array.from(document.querySelectorAll(id + ' input'), (i) => i.value)
      data.args = entries('#launch_args')
      data.resume = entries('#resume_args')
      protectedAction('Save a new version of ' + data.name, async (credentials) => {
        await api('profile_save', { id: p.id, profile: data, reload_when_idle:reloadWhenIdle, ...credentials })
        await refresh()
      })
    },
  )
}
function download(name, blob) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
let toolsPane='Integrations'
let pollingTools=false
setInterval(async()=>{
  if(pollingTools || document.hidden || dlg.open || !state?.tools || !$('#owner-menu'))return
  pollingTools=true
  try{
    const s=state
    const {requests}=await api('tool_inbox')
    if(state!==s || !requests || dlg.open || !$('#owner-menu'))return
    const count=$('#owner-menu [data-id=Tools] .menu-count')
    if(count) count.textContent=requests.filter(r=>r.stage==='owner').length || ''
    if(JSON.stringify(requests)!==JSON.stringify(s.tools.requests)){
      s.tools.requests=requests
      if(tab==='Tools')renderTools($('#content'),s)
    }
  }catch{}finally{pollingTools=false}
},12000)
const toolName=id=>state.tools.registry[id] || id
const who=id=>state.tools.subjects.find(a=>a.id===id)?.name || id || 'Owner'
const taskName=id=>state.tasks.find(t=>t.id===id)?.title || id || 'All tasks'
const accessMode = [['default','ATC default'],['ask','Ask owner'],['allow','Allow'],['deny','Deny']]
function wapProposal(w){
  if(w.mode==='create')return 'Create '+w.preset+' profile “'+w.name+'”'
  const verb={disabled:'Disable',revoked:'Revoke',enable:'Enable',install:'Install and enable',cancel:'Cancel installation of'}[w.mode]
  return verb+' '+who(w.profile_id)+' ('+w.profile_id.slice(-8)+') on '+who(w.id)+' ('+w.id.slice(-8)+') · version '+w.version
}
function requestContext(r) {
  return '<small>'+esc([r.device?who(r.device)+' / '+who(r.profile):who(r.actor),taskName(r.task_id)].join(' · '))+'</small>' +
    (r.lead ? '<p>Coordinator · '+esc(r.lead==='owner'?'Owner':who(r.lead))+'</p>' : '')
}
function renderTools(node,s) {
  const a=s.tools
  const panes=['Integrations','Requests','Permissions','Rules']
  const m=a.integrations
  const total=a.grants.length+a.blocks.length
  const tabs=panes.map(p=>button(p+(p==='Requests'?' · '+a.requests.length:p==='Rules'?' · '+total:''),'access-pane',p)
    .replace('<button ','<button aria-pressed="'+(toolsPane===p)+'" ')).join('')
  let body=''
  if(toolsPane==='Integrations'){
    const integration=(title,status,icon,text,action)=>'<article><div class="row spread"><h2>'+menuIcon(icon)+esc(title)+'</h2>'+
      tag(status)+'</div><p>'+esc(text)+'</p>'+action+'</article>'
    body='<div class="tool-connections">'+
      integration('PMFA',m.passwords?'Locked':'Offline','PasswordManager',
        'Create or import a KeePass database (.kdbx). Approved agents can check availability only.',
        button('Open vault','tab','PasswordManager','primary'))+
      integration('CamoFox MCP',m.browser?'Connected':'Offline','Browser',
        'Read public pages in fresh browser sessions. Available destinations are example, wiki, keepassxc and bitwarden.',
        m.browser?button('Test browser','access-browser'):'')+
      integration('Telegram bot',m.telegram?'Connected':'Not configured','Telegram',
        'Send a fixed task alert to the owner’s configured chat. No custom recipients or message bodies.',
        button('Setup details','access-telegram'))+
      '</div><h2>ATC tools</h2><div class="tool-index">'+Object.keys(a.registry).filter(k=>!['browser','passwords','telegram','goals'].includes(k))
        .map(k=>'<span>'+esc(toolName(k))+'</span>').join('')+'</div>'
  }else if(toolsPane==='Requests'){
    body=collection(a.requests.map(r=>card(toolName(r.tool),requestContext(r)+
      row(tag(r.stage==='coordinator'?'Awaiting coordinator':'Awaiting owner')+time(r.created_at))+
      (r.wap?'<p>'+esc(wapProposal(r.wap))+'</p>':'')+
      (r.change?'<p>Proposed permission for '+esc(who(r.subject))+' · '+esc(r.change)+'</p>':'')+
      (r.reason?'<p>Request note · '+esc(r.reason)+'</p>':''),
      (r.stage==='owner'?button('Review','access-approve',r.id,'primary'):'')+button('Deny','access-deny',r.id,'danger'))),
      'No pending tool requests.')
  }else if(toolsPane==='Permissions'){
    body='<p class="muted">ATC defaults preserve existing access. Worker requests require the device, its service connection and the profile. Deny takes priority.</p>'+
      [['coordinator','Coordinators'],['device','Devices and services'],['profile','Worker profiles']].map(([type,title])=>
        '<h2>'+title+'</h2>'+collection(a.subjects.filter(x=>x.type===type).map(x=>card(x.name,
          row(tag(x.scope || (type==='device'?(x.online?'Online':'Offline'):x.active?'Active':'Disabled'))+
            tag(Object.keys(a.rules[x.id].modes).length+' overrides'))+
            '<p><small>'+esc(x.id.slice(-8))+(type==='device'?' · systemd · '+(x.bridge?'Tool bridge available':'Check device version'):'')+'</small></p>',
          button('Permissions','access-rules',x.id)+(type==='device'?button('Service permissions','access-rules','unit:'+x.id):''))),
          'No connections.',true)).join('')
  }else{
    body=row(button('Restrict a task','access-block','','primary'))+'<h2>Task restrictions</h2>'+
      collection(a.blocks.map(b=>card(toolName(b.tool),'<p>'+esc(taskName(b.task_id))+' · '+esc(b.subject?who(b.subject):'Everyone except owner')+'</p>',
        button('Remove restriction','access-unblock',b.id))),'No task restrictions.')+
      '<h2>Time-limited approvals</h2>'+collection(a.grants.map(g=>card(toolName(g.tool),requestContext(g)+
        '<p>Expires '+esc(new Date(g.expires).toLocaleString())+'</p>',button('Revoke','access-revoke',g.id,'danger'))),'No active approvals.')
  }
  node.innerHTML='<div class="row tool-tabs">'+tabs+'</div><div class="tool-content">'+body+'</div>'
}
function manage(op,data={}) {return api('tools_manage',{...data,op})}
async function saveAccess(op,data) {
  await manage(op,data)
  await refresh()
}
async function accessCommand(cmd,id) {
  const a=state.tools
  if(cmd==='access-pane'){toolsPane=id;return renderTools($('#content'),state)}
  if(cmd==='access-telegram') return modal('Telegram bot','<p>Configure ATC_TELEGRAM_BOT_TOKEN and ATC_TELEGRAM_CHAT_ID in the main server’s private <code>~/.config/atc/telegram.env</code> file. Restart the ATC browser service. Keep these values out of tasks and worker profiles.</p><p>Only use a host isolated from full-access workers.</p>')
  if(cmd==='access-browser'){
    modal('Test browser','<p>Checking example.org through CamoFox MCP…</p>')
    const res=await api('tools_check')
    if(dlg.open && $('#body h2')?.textContent==='Test browser') modal('Browser connected','<p>'+esc(res.source)+'</p><pre>'+esc(res.untrusted_text.slice(0,350))+'</pre>')
    return
  }
  if(cmd==='access-rules'){
    const person=a.subjects.find(x=>x.id===id)
    const rules=a.rules[id]?.modes || {}
    return promptForm('Permissions · '+person.name,
      '<p>'+esc(person.type)+' · '+esc(id.slice(-8))+'</p><p>ATC default keeps existing rights. New tools need approval. Allow stays within the original role. PMFA grants an availability check only. Only the owner can edit coordinators or ATC settings. A changed rule cancels its active approvals.</p>'+
      '<div class="permission-list">'+Object.entries(a.registry).map(([key,title])=>select(key,title,accessMode,rules[key] || 'default')).join('')+'</div>'+
      otp(),'Save permissions',({otp,...modes})=>saveAccess('rules',{subject:id,modes,otp}))
  }
  if(cmd==='access-block') return promptForm('Restrict a task',
    select('task_id','Task',state.tasks.map(t=>[t.id,t.title]))+select('tool','Tool',Object.entries(a.registry))+
    select('subject','Applies to',[['','Everyone except owner'],...a.subjects.map(x=>[x.id,x.name+' · '+x.id.slice(-6)])])+otp(),
    'Restrict tool',data=>saveAccess('block',data))
  if(cmd==='access-approve'){
    const r=a.requests.find(x=>x.id===id)
    if(r.wap)return protectedAction(wapProposal(r.wap),auth=>saveAccess('approve',{id,...auth}))
    if(r.change)return protectedAction('Set '+toolName(r.tool)+' to '+r.change+' for '+who(r.subject)+' ('+r.subject.slice(-8)+')',auth=>saveAccess('approve',{id,...auth}))
    const scopes=[['global','All tasks for this identity']]
    if(r.task_id)scopes.unshift(['task','This task only'])
    return promptForm('Approve '+toolName(r.tool),requestContext(r)+
      select('scope','Scope',scopes)+input('minutes','Duration in minutes (1–43,200)','number',30).replace('type="number"','type="number" min="1" max="43200"')+
      '<p>New worker tasks still need their coordinator’s review.</p>'+otp(),'Approve access',
      data=>saveAccess('approve',{id,...data,minutes:Number(data.minutes)}))
  }
  const op=cmd.slice(7)
  return protectedAction(({deny:'Deny request',unblock:'Remove task restriction',revoke:'Revoke approval'})[op],auth=>saveAccess(op,{id,...auth}))
}
async function renderVault(node,s) {
  if(!s.tools.integrations.passwords){node.innerHTML='<article>Vault service offline. Check the ATC vault unit on the main server.</article>';return}
  const {databases}=await manage('list')
  if(!node.isConnected || tab!=='PasswordManager')return
  node.innerHTML='<article class="vault-lead"><div class="row spread"><h2>'+menuIcon('PasswordManager')+'Password Manager for Agents</h2>'+tag('Locked')+'</div>'+
    '<p>Each database stays encrypted in a separate Podman volume. Unlock for one operation with your master password. Keep your own backup.</p>'+
    row(button('Create database','vault-create','','primary')+button('Import .kdbx','vault-import'))+'</article>'+
    '<p class="muted">Owner only. Agent sign-in is locked. Use synthetic data while full-access workers share the server account.</p>'+
    collection(databases.map(d=>card('Database · '+d.id.slice(0,8),row(tag('KDBX')+time(d.created)+'<small>'+Math.ceil(d.size/1024)+' KiB</small>'),
      button('Inspect','vault-inspect',d.id)+button('Add login','vault-add',d.id)+button('Export','vault-export',d.id)+button('Remove','vault-remove',d.id,'danger'))),
      'No databases yet.')
}
async function vaultCommand(op,id) {
  const title=({create:'Create database',import:'Import KeePass database',inspect:'Inspect database',add:'Add login',export:'Export encrypted database',remove:'Remove encrypted database'})[op]
  const secret=(name,label,required=true)=>input(name,label,'password','',required).replace('type="password"','type="password" autocomplete="new-password"')
  const unlock=!['export','remove'].includes(op)
  const file=(name,label,required)=>'<label>'+label+'<input type="file" name="'+name+'" '+(required?'accept=".kdbx" required':'')+'></label>'
  return promptForm(title,
    (op==='remove'?'<p>Permanently remove this database from this vault? Export a copy first.</p>':'')+
    (op==='import'?file('data','Encrypted .kdbx file (up to 16 MiB)',true):'')+
    (unlock?secret('master',op==='create'?'New master password (14+ characters)':'Database master password')+
      (op==='create'?secret('repeat','Confirm master password'):file('keyfile','Key file, if used',false)):'')+
    (op==='add'?input('label','Entry name')+input('login','Username')+secret('password','Password')+secret('totp','TOTP secret (optional)',false):'')+
    otp(),title,async data=>{
      if(op==='create' && (data.master!==data.repeat || data.master.length<14))throw Error('Use matching passwords of at least 14 characters.')
      delete data.repeat
      for(const name of ['data','keyfile']){
        const f=data[name]
        if(!f?.size){delete data[name];continue}
        if(f.size>(name==='data'?16:1)*1024*1024)throw Error('File is too large.')
        data[name]=await new Promise((resolve,reject)=>{
          const r=new FileReader()
          r.onload=()=>resolve(String(r.result).split(',')[1])
          r.onerror=()=>reject(Error('Could not read file'))
          r.readAsDataURL(f)
        })
      }
      $('#prompt').reset()
      const result=await manage(op,{id,...data})
      if(op==='export')download(id,new Blob([Uint8Array.from(atob(result.data),c=>c.charCodeAt(0))],{type:'application/octet-stream'}))
      await refresh()
      if(result.entries!=null)modal('Database locked','<p>'+esc(result.entries)+' entries · '+esc(result.totp)+' with TOTP</p>')
    })
}

async function command(cmd, id) {
  if(cmd.startsWith('wap-'))return wapCommand(cmd,id)
  if(cmd==='instruction-edit')return editInstructions(id)
  if(cmd.startsWith('access-'))return accessCommand(cmd,id)
  if(cmd.startsWith('vault-'))return vaultCommand(cmd.slice(6),id)
  if (cmd.startsWith('dict-')) return dictionaryCommand(cmd,id)
  if (cmd.startsWith('goal-')) return goalCommand(cmd.slice(5), id)
  switch (cmd) {
    case 'wiki-topic':
      if (id && ![...(state.wiki?.topics||[]),...(state.wiki?.references||[])].some(t=>t.id===id)) return
      wikiTopic=id
      history.replaceState(null,'',location.pathname+location.search+(id ? '#wiki-'+id : ''))
      tab='Wiki'
      return refresh()
    case 'profile_approve_idle_reload': {
      const profile = state.profiles.find(x=>x.id===id)
      if (!profile?.reload_eligible || profile.reload_approved) return
      return protectedAction('Approve only this version to reload when idle',async auth=>{
        await api('profile_approve_idle_reload',{id,version:profile.version,...auth})
        await refresh()
      })
    }
    case 'refresh':
      return refresh()
    case 'inbox':
    case 'inbox-page':
      if (cmd === 'inbox') inbox = id
      inboxPage = cmd === 'inbox' ? 0 : Number(id)
      await render(state)
      return $('[data-cmd="inbox"][aria-pressed="true"]').focus()
    case 'tab':
      if ($('#owner-menu').hidePopover && $('#owner-menu').matches(':popover-open')) $('#owner-menu').hidePopover()
      if (location.hash.startsWith('#wiki-')) history.replaceState(null,'',location.pathname+location.search)
      wikiTopic=''
      if (id === 'Notifications') {
        inbox = 'Important'
        inboxPage = 0
      }
      tab = id
      filters = {}
      cursor = ''
      await refresh()
      window.scrollTo(0,0)
      $('.workspace-page h1')?.focus({preventScroll:true})
      return
    case 'filters':
      $('#more').hidden = !$('#more').hidden
      $('#filters [data-cmd="filters"]').setAttribute('aria-expanded',String(!$('#more').hidden))
      return
    case 'clear-exclusions':
      document.querySelectorAll('#filters input[name^="exclude_"]').forEach(el => { el.checked = false })
      return $('#filters').requestSubmit()
    case 'reset':
      if (tab === 'Tasks') excluded = defaultExcluded
      filters = {}
      cursor = ''
      return refresh()
    case 'page-blockers':
      if (tab !== 'Blockers') return
      cursor = id
      return showBlockers()
    case 'page-search':
      if (!['Tasks','Activity'].includes(tab) || !/^\d{1,10}$/.test(id)) return
      cursor = id
      return search()
    case 'page-local': {
      const m = /^([A-Za-z]+):(\d{1,10})$/.exec(id)
      const displayed = tab === 'Coordinators' ? ['Clients','Connections'] : tab === 'Wiki' ? ['WikiTools'] : [tab]
      if (!m || !displayed.includes(m[1])) return
      localPages.set(m[1],Number(m[2]))
      return render(state)
    }
    case 'new':
      return create()
    case 'sub':
      return create(id)
    case 'discussion':
      return discussionSettings(id)
    case 'proposalApprove':
    case 'proposalDecline': {
      const [task_id, question_id, revision, change] = id.split(':')
      const answer = cmd === 'proposalApprove' ? 'approve' : 'decline'
      if (!confirm((change ? 'Change your recorded decision to ' : 'Record your decision to ') + answer + ' this proposal?')) return
      await tool('record_private_decision', {
        task_id,
        question_id,
        answer,
        request_id: crypto.randomUUID(),
        clarify_revision: !change && revision ? Number(revision) : undefined,
        change_revision: change ? Number(revision) : undefined,
      })
      return discussionSettings(task_id)
    }
    case 'approvedWorker': {
      const { task } = await tool('get_task', { task_id: id })
      const { device_id, profile_id } = task.handoff.worker
      if (!confirm('Queue the approved scope on ' + device_id + ' with ' + profile_id + '?')) return
      await tool('assign_task', { task_id: id, device_id, profile_id })
      return detail(id)
    }
    case 'Approved':
    case 'Declined': {
      const [task_id, token] = id.split(':')
      if (!confirm('Set owner approval to ' + cmd + ' for this exact scope?')) return
      await tool('decide_handoff', { task_id, token, decision: cmd })
      return detail(task_id)
    }
    case 'task':
      return detail(id)
    case 'priority':
      return promptForm(
        'Change priority',
        input(
          'priority',
          'Higher values run first',
          'number',
          state.tasks.find((t) => t.id === id)?.priority || 0,
        ),
        'Save',
        async (data) => {
          await tool('set_task_priority', { task_id: id, priority: Number(data.priority) })
          await refresh()
        },
      )
    case 'assign': {
      const task=state.tasks.find(t=>t.id===id)
      promptForm(
        'Assign task',
        assignment(task),
        'Assign',
        async (data) => {
          parseLaunchUI(data)
          await tool('assign_task', { task_id: id, ...data })
          await refresh()
        },
      )
      return bindAssignment(task)
    }
    case 'send':
      return promptForm('Send input', area('text', 'Message to worker', '', true), 'Send', async (data) => {
        await tool('send_input', { task_id: id, ...data })
        await detail(id)
      })
    case 'bulk': {
      const ids = Array.from(document.querySelectorAll('[name=delete]:checked'), (v) => v.value)
      if (!ids.length) throw Error('Select at least one task.')
      return protectedAction(
        'Permanently delete ' + ids.length + ' selected tasks',
        async (auth) => {
          await api('delete_tasks', { ...auth, ids })
          await refresh()
        },
        true,
      )
    }
    case 'cancel_task':
    case 'retry_task':
    case 'resume_task':
    case 'investigate_task':
    case 'mark_complete_unverified':
    case 'mark_verified_complete':
    case 'request_logs': {
      if (!confirm(cmd.replaceAll('_', ' ') + '?')) return
      await tool(cmd, {
        task_id: id,
        ...(cmd === 'mark_verified_complete' ? { person_confirmed: true } : {}),
      })
      return detail(id)
    }
    case 'pair': {
      const r = await api('pair_code')
      return modal(
        'Pair a Linux device',
        '<p>Run <code>scripts/setup.sh device</code> on the device. Use this URL and code within five minutes.</p><p><code>' +
          esc(location.origin) +
          '</code></p><p><code>' +
          esc(r.code) +
          '</code></p><p>Refresh Devices and approve only the matching device ID.</p>' +
          button('Refresh devices', 'refresh'),
      )
    }
    case 'approve_device': {
      const d = state.devices.find(x => x.id === id)
      if (!d) return
      if (!d.assisted) {
        if (!confirm('Approve this device?')) return
        await api('approve_device', { id })
        return refresh()
      }
      return promptForm('Approve ' + d.name + '?',
        '<p>Match the exact device ID before approving: <code>' + esc(d.id) +
        '</code>. Confirm with your password and a fresh authenticator code.</p>' + input('password','ATC password','password') + otp(), 'Approve device',
        async auth => { await api('approve_device', { id, ...auth }); await refresh() })
    }
    case 'approve_profile_web': {
      const d = state.devices.find(x => x.id === id)
      const p = d && state.profiles.find(p => p.kind === 'official_' + d.assisted && !p.disabled && !d.active?.[p.id])
      if (!p) return
      return promptForm('Approve ' + p.name + '?',
        '<p>Device: ' + esc(d.name) + ' · <code>' + esc(d.id) +
        '</code></p><p>Profile: ' + esc(p.name) + ' · <code>' + esc(p.id) +
        '</code><br>Version: <code>' + esc(p.version) +
        '</code></p><p>Approve only if these match. Confirm with your password and a fresh authenticator code.</p>' + input('password','ATC password','password') + otp(),
        'Approve profile',
        async auth => {
          await api('approve_profile_web', { id, profile_id:p.id, version:p.version, ...auth })
          await refresh()
          $('#status').textContent = 'Activation approved for two minutes. The Debian worker must claim it locally.'
        })
    }
    case 'revoke_device':
      return promptForm(
        'Revoke this device?',
        select('mode', 'Running work', ['pause', 'interrupt']),
        'Revoke',
        async (data) => {
          await api('revoke_device', { id, interrupt: data.mode === 'interrupt' })
          await refresh()
        },
      )
    case 'coordinator-add':
      return promptForm('Add coordinator',
        input('name', 'Coordinator name') +
        select('scope', 'Access level', [['atc:read','Read-only'], ['atc:write','Full task control']], 'atc:read') +
        area('redirect_uris', 'Exact HTTPS redirect URIs (one per line)', '', true) +
        '<p>Use a fresh code from your authenticator to confirm.</p>' + otp(),
        'Create coordinator client',
        async (data) => {
          const redirect_uris = data.redirect_uris.split(/\r?\n/).map(v => v.trim()).filter(Boolean)
          const c = await api('coordinator_client_create', { ...data, redirect_uris })
          await render(await api('state'))
          clientDetails(c)
        },
      )
    case 'coordinator-details': {
      const c = state.clients.find(c => c.id === id)
      if (c) clientDetails(c)
      return
    }
    case 'coordinator-rename': {
      const c = state.clients.find(c => c.id === id)
      return promptForm('Rename coordinator',
        '<p>Changes the display name on all connections and past tasks. Use a public label without personal information.</p>' +
        input('name', 'Display name', 'text', c.name) + otp(), 'Save name',
        async data => {
          await api('coordinator_rename', { ...data, client_id: id })
          await refresh()
        })
    }
    case 'coordinator-revoke':
      return promptForm('Revoke coordinator client?',
        '<p>This blocks new authorization and invalidates all access and refresh tokens for this client. To reconnect, create a new client.</p>' + otp(),
        'Revoke client',
        async data => {
          await api('coordinator_client_revoke', { ...data, client_id: id })
          await refresh()
        },
      )
    case 'revoke':
      return promptForm('Revoke this connection?',
        '<p>This connection’s tokens will stop working.</p>' + otp(), 'Revoke connection',
        async data => {
          await api('revoke', { ...data, id })
          await refresh()
        },
      )
    case 'profile_toggle':
      if (!confirm(cmd.replaceAll('_', ' ') + '?')) return
      await api(cmd, { id })
      return refresh()
    case 'harness-defaults': {
      const [deviceId,profileId]=id.split(':')
      const d=state.devices.find(x=>x.id===deviceId)
      const cap=taskCapabilities(deviceId,profileId)
      if(!d||!cap)return
      return promptForm('Default harness options for '+d.name,
        launchFieldsUI(cap,d.harness_defaults?.[profileId])+input('password','ATC password','password')+otp(),
        'Save defaults',async data=>{
          const {password,otp,...opts}=parseLaunchUI(data)
          await api('harness_defaults',{id:deviceId,profile_id:profileId,password,otp,options:opts})
          await refresh()
        })
    }
    case 'defaults': {
      const d = state.devices.find((d) => d.id === id)
      return promptForm(
        'Device defaults',
        select(
          'profile_id',
          'Active profile',
          profiles().filter(([k]) => d.active[k] && !d.wap_state?.[k]),
          d.default_profile,
        ) +
          input('model', 'Model (empty for harness default)', 'text', d.models?.[d.default_profile], false) +
          input(
            'limit',
            'Concurrent runs for this profile (0 unlimited)',
            'number',
            state.settings.limits[id + ':' + d.default_profile] ?? state.settings.concurrency,
          ),
        'Save',
        async (data) => {
          const { profile_id, model, limit } = data
          await api('device_defaults', { id, profile_id, model, limit: Number(limit) })
          await refresh()
        },
      )
    }
    case 'terminal':
      return terminalView(...id.split('/'))
    case 'link':
      if (id.startsWith('goal_')) return reloadGoal(id)
      if (state.tasks.some((t) => t.id === id)) return detail(id)
      tab = id.startsWith('dev_')
        ? 'Devices'
        : id.startsWith('prf_')
          ? 'Profiles'
          : id === 'backups'
            ? 'Backups'
            : id === 'settings'
              ? 'Settings'
              : 'Activity'
      return refresh()
    case 'read': {
      const ids = id ? [id] : inboxItems().filter(n => !n.read).map(n => n.id)
      for (let i = 0; i < ids.length; i += 500)
        await tool('mark_notifications_read', { notification_ids: ids.slice(i, i + 500) })
      return refresh()
    }
    case 'clear':
      await api('clear')
      return refresh()
    case 'diagnostics':
      return download(
        'atc-diagnostics.json',
        new Blob([JSON.stringify(await api('diagnostics'), null, 2)], { type: 'application/json' }),
      )
    case 'profile-view': {
      const p=state.profiles.find(p=>p.id===id)
      if (p) profileView(p)
      return
    }
    case 'edit':
      if (!id) return profileForm()
      return protectedAction('Unlock profile editor', async (auth) =>
        profileForm(await api('profile_get', { ...auth, id })),
      )
    case 'add_arg':
      $('#' + id).insertAdjacentHTML('beforeend', input('argument', 'Argument', 'text', '', false))
      return
    case 'remove_arg':
      $('#' + id).lastElementChild?.remove()
      return
    case 'profile_delete':
      return protectedAction(
        'Delete profile permanently',
        async (auth) => {
          await api('profile_delete', { id, ...auth })
          await refresh()
        },
        true,
      )
    case 'backup_create':
      await api('backup_create')
      return refresh()
    case 'download':
      return protectedAction('Download unencrypted archive', async (auth) => {
        const r = await api('backup_download', { id, ...auth })
        download(
          id + '.zip',
          new Blob([Uint8Array.from(atob(r.data), (v) => v.charCodeAt(0))], { type: 'application/zip' }),
        )
        dlg.close()
      })
    case 'restore':
      return promptForm(
        'Replace coordinator state',
        (!id
          ? '<label>Trusted ATC archive<input type="file" id="file" accept=".zip" required></label>'
          : '') +
          '<p>This will overwrite all current data and sessions. Create a backup first. Type RESTORE to confirm.</p>' +
          input('confirm', 'Confirmation'),
        'Continue',
        async (data) => {
          if (data.confirm !== 'RESTORE') throw Error('Confirmation did not match.')
          const payload = { id, confirm: true }
          if (!id) {
            const file = $('#file').files[0]
            if (file.size > 96 * 1024 * 1024) throw Error('Archive too large.')
            payload.data = await new Promise((resolve, reject) => {
              const r = new FileReader()
              r.onload = () => resolve(r.result.split(',')[1])
              r.onerror = reject
              r.readAsDataURL(file)
            })
          }
          protectedAction('Restore backup', async (auth) => {
            await api('backup_restore', { ...payload, ...auth })
            location.reload()
          })
        },
      )
    case 'password':
      return promptForm(
        'New password',
        input('password', 'New password · 12 characters minimum', 'password'),
        'Continue',
        (data) =>
          protectedAction('Change password', async (auth) => {
            await api('password_change', { ...data, ...auth })
            await refresh()
          }),
      )
    case 'totp':
      return protectedAction('Replace authenticator', async (auth) => {
        const c = await api('totp_start', auth)
        promptForm('Set up authenticator', seed(c), 'Confirm', async (data) => {
          await api('totp_finish', { ref: c.ref, ...data })
          await refresh()
        })
      })
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-cmd]')
  if (btn) act(() => command(btn.dataset.cmd, btn.dataset.id), btn)
})
dlg.addEventListener('close', () => {
  $('#body').replaceChildren()
})
let goalView
function goalStatus(g) {
  return (
    tag(g.status === 'complete_unverified' ? 'Finished (unverified)' : g.status) +
    (g.needs_review ? tag('Needs review') : '')
  )
}
async function reloadGoal(id) {
  return showGoal(id)
}
function coordinatorName(id) {
  const c = state.coordinators.find((x) => x.id === id)
  return id==='owner' ? 'Owner' : c?.name || (id?'Coordinator · '+id.slice(-6):'Unassigned')
}
function goalEvent(e) {
  const fields = [
    'description',
    'criteria',
    'note',
    'reason',
    'evidence',
    'exception',
    'questions',
    'state',
    'prior_reports',
    'previous_coordinator',
    'coordinator_id',
    'profile_id',
    'device_id',
  ]
  const details = fields
    .filter((k) => e[k] != null && e[k] !== '')
    .map((k) => k.replaceAll('_', ' ') + ' · ' + (k.includes('coordinator') ? coordinatorName(e[k]) : e[k]))
    .join('\n')
  return card(
    e.kind.replaceAll('_', ' ') + (e.title ? ' · ' + e.title : ''),
    row(time(e.created_at) + tag(coordinatorName(e.actor)) + (e.status ? tag(e.status) : '')) +
      '<pre>' +
      esc([details, e.report?.body, ...(e.report?.file_paths || [])].filter(Boolean).join('\n')) +
      '</pre>',
    e.task_id && state.tasks.some((t) => t.id === e.task_id) ? button('View task', 'task', e.task_id) : '',
  )
}
async function showGoal(goal_id, cursor) {
  const data = await tool('get_goal', { goal_id, cursor })
  const dictionaryLabel = data.dictionary_matches ? 'Review Dictionary (' + data.dictionary_matches + ')' : 'Review Dictionary'
  if (cursor) {
    $('#history').innerHTML += data.events.map(goalEvent).join('')
    $('#older').innerHTML = data.next_cursor ? button('Older updates', 'goal-more', data.next_cursor) : ''
    return
  }
  goalView = data
  const { goal: g, coordinators, events, next_cursor } = data
  const active = g.status === 'active',
    needsReason = !g.links.length || g.links.some((l) => l.status === 'cancelled')
  const available = coordinators.filter((c) => !g.members.includes(c.id))
  const actions = active
    ? button(dictionaryLabel,'dict-review',goal_id) + button('Edit goal', 'goal-edit') +
      button('Add progress', 'goal-note') +
      (!g.open_count ? button('Finish unverified', 'goal-finish', '', 'primary') : '')
    : button('Reopen', 'goal-reopen') +
      (g.status === 'complete_unverified' && !g.needs_review && !g.open_count
        ? button('Verify completion', 'goal-verify', '', 'primary')
        : '')
  modal(
    g.title,
    row((g.links.length ? button('Back to task','task',g.links[0].task_id) : '') +
      goalStatus(g) + button('Refresh', 'goal-open', goal_id) + actions) +
      '<pre>' +
      esc(g.description) +
      '</pre><h3>Completion criteria</h3><pre>' +
      esc(g.criteria) +
      '</pre>' +
      (g.evidence
        ? '<h3>Closing evidence</h3><pre>' +
          esc([g.evidence, g.exception].filter(Boolean).join('\n')) +
          '</pre>'
        : '') +
      routingPanel(g, (data.routing_options || []).map(c => [c.id, c.name + ' · ' + c.id]), active) +
      '<h3>Coordinators</h3>' +
      g.members
        .map((id) =>
          row(
            tag(coordinatorName(id)) +
              (coordinators.some((c) => c.id === id) ? '' : tag('Inactive')) +
              (active && !g.links.some((l) => l.coordinator_id === id)
                ? button('Remove', 'goal-remove', id)
                : ''),
          ),
        )
        .join('') +
      (active && available.length ? button('Add coordinator', 'goal-add') : '') +
      g.links.map(l=>row(tag(l.status) + esc(l.title) +
        (l.coordinator_id ? tag(coordinatorName(l.coordinator_id)) : '') +
        (active ? button('Assign coordinator','goal-assign',l.task_id) : ''))).join('') +
      '<h3>Progress</h3><div id="history">' +
      events.map(goalEvent).join('') +
      '</div><div id="older">' +
      (next_cursor ? button('Older updates', 'goal-more', next_cursor) : '') +
      '</div>',
  )
  bindRouting('set_goal_routing', { goal_id, revision: g.revision }, () => reloadGoal(goal_id))
  goalView.needsReason = needsReason
}
async function goalCommand(cmd, id) {
  if (cmd === 'open') return reloadGoal(id)
  const g = goalView.goal
  const target = { goal_id: g.id, revision: g.revision }
  const save = async (name, args = {}) => {
    const { goal } = await tool(name, { ...target, ...args })
    await reloadGoal(goal.id)
  }
  if (cmd === 'edit')
    return promptForm(
      'Edit goal',
      input('title', 'Title', 'text', g?.title) +
        area('description', 'Detailed description', g?.description, true) +
        area('criteria', 'Completion criteria', g?.criteria, true) + button('Preview Dictionary','dict-preview') + '<div id="dictionaryPreview"></div>',
      'Save goal',
      (q) => save('update_goal', q),
    )
  const options = goalView.coordinators.map((c) => [c.id, coordinatorName(c.id)])
  switch (cmd) {
    case 'more':
      return showGoal(g.id, id)
    case 'note':
      return promptForm('Add progress', area('note', 'Progress toward completion', '', true), 'Record', (q) =>
        save('add_goal_progress', q),
      )
    case 'add':
      return promptForm(
        'Add coordinator',
        select(
          'coordinator_id',
          'Coordinator',
          options.filter(([c]) => !g.members.includes(c)),
        ),
        'Add',
        (q) => save('add_goal_member', q),
      )
    case 'remove':
      return save('remove_goal_member', { coordinator_id: id })
    case 'assign':
      return promptForm(
        'Assign coordinator',
        select(
          'coordinator_id',
          'Responsible coordinator',
          [['', 'Unassigned'], ...options.filter(([c]) => g.members.includes(c))],
          g.links.find((l) => l.task_id === id).coordinator_id,
        ),
        'Save',
        (q) => save('assign_goal_task', { task_id: id, coordinator_id: q.coordinator_id || null }),
      )
    case 'finish':
      return promptForm(
        'Finish unverified',
        '<pre>' +
          esc(g.criteria) +
          '</pre>' +
          area('evidence', 'How were the criteria met?', '', true) +
          (goalView.needsReason ? area('exception', 'Explain cancelled or missing tasks', '', true) : ''),
        'Submit for review',
        (q) => save('finish_goal', q),
      )
    case 'verify':
      return promptForm(
        'Verify completion',
        '<pre>' + esc(g.criteria + '\n' + g.evidence) + '</pre>',
        'Confirm verification',
        () => save('verify_goal'),
      )
    case 'reopen':
      return promptForm('Reopen goal', area('reason', 'Reason', '', true), 'Reopen', (q) =>
        save('reopen_goal', q),
      )
  }
}

act(start)
