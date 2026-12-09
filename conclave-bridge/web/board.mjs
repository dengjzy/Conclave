const columns = [
  ['backlog', 'Backlog'],
  ['todo', 'Todo'],
  ['in_progress', 'In Progress'],
  ['in_review', 'In Review'],
  ['done', 'Done'],
]
const statuses = new Map([...columns, ['archived', 'Archived']])
const priorities = { low: '低优先级', medium: '中优先级', high: '高优先级' }
const defaultModes = [
  { id: 'ask', label: '询问确认' },
  { id: 'acceptEdits', label: '允许编辑' },
  { id: 'plan', label: '计划' },
  { id: 'auto', label: '自动' },
  { id: 'readOnly', label: '只读' },
  { id: 'bypass', label: '绕过审批' },
]
const emptyCatalog = { workspaceRoots: [], nodes: [], agents: [] }
const manual = '@manual'
const tokenKey = 'conclave-bridge-token'
const viewKey = 'conclave-bridge-view'
const get = (id) => document.getElementById(id)
const loginView = get('login-view')
const loginForm = get('login-form')
const createForm = get('create-form')
const feedbackForm = get('feedback-form')
const createDialog = get('create-dialog')
const feedbackDialog = get('feedback-dialog')
const detailDialog = get('detail-dialog')
const pickerFields = ['projectDir', 'nodeId', 'agent']
const pendingTasks = new Set()
let token = ''
let session = 0
let signedIn = false
let view = sessionStorage.getItem(viewKey) === 'inbox' ? 'inbox' : 'board'
let tasks = []
let catalog = emptyCatalog
let detailId = null
let feedbackId = null
let summaryKey = null
let revision = 0
let refreshing = false

function node(tag, content, className) {
  const element = document.createElement(tag)
  if (content !== undefined) element.textContent = content
  if (className) element.className = className
  return element
}

function button(label, onClick, className, disabled = false) {
  const element = node('button', label, className)
  element.type = 'button'
  element.disabled = disabled
  element.addEventListener('click', onClick)
  return element
}

function message(id, text = '') {
  const element = get(id)
  element.textContent = text
  element.hidden = !text
}

function httpUrl(value) {
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null
}

function externalLink(url, label) {
  const link = node('a', label)
  link.href = url.href
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  return link
}

async function api(path, method = 'GET', body) {
  const currentSession = session
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
  })
  if (response.status === 401) {
    const reason = 'Token 无效或已失效。'
    if (currentSession === session) logOut(reason)
    throw new Error(reason)
  }
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? '请求失败（' + response.status + '）')
  return result
}

function showViews() {
  loginView.hidden = signedIn
  get('account-actions').hidden = !signedIn
  get('board-tab').parentElement.hidden = !signedIn
  get('board-tab').setAttribute('aria-pressed', view === 'board')
  get('inbox-tab').setAttribute('aria-pressed', view === 'inbox')
  get('filter-label').hidden = view !== 'board'
  get('board-view').hidden = !signedIn || view !== 'board'
  get('inbox-view').hidden = !signedIn || view !== 'inbox'
}

function logOut(reason) {
  session++
  signedIn = false
  token = ''
  sessionStorage.removeItem(tokenKey)
  tasks = []
  catalog = emptyCatalog
  get('token').value = ''
  for (const dialog of [feedbackDialog, createDialog, detailDialog]) dialog.close()
  get('board-view').replaceChildren()
  get('inbox-view').replaceChildren()
  message('login-error', reason)
  message('board-error')
  showViews()
  get('token').focus()
}

async function connect(value) {
  const currentSession = ++session
  const submit = loginForm.querySelector('button')
  submit.disabled = true
  token = value
  message('login-error')
  try {
    const result = await api('/api/tasks')
    if (currentSession !== session) return
    sessionStorage.setItem(tokenKey, value)
    get('token').value = ''
    signedIn = true
    tasks = result.tasks
    showViews()
    renderTasks()
    void refreshCatalog(currentSession)
  } catch (error) {
    if (currentSession === session) {
      token = ''
      message('login-error', error.message)
    }
  } finally {
    submit.disabled = false
  }
}

async function refreshCatalog(currentSession) {
  let result
  try {
    result = await api('/api/conclave/agents')
  } catch (error) {
    result = { reason: error.message }
  }
  if (currentSession !== session) return
  catalog = { ...emptyCatalog, ...result }
  renderPickers()
  if (detailDialog.open) renderDetail()
}

async function refreshTasks() {
  if (!signedIn || refreshing || pendingTasks.size) return
  refreshing = true
  const currentSession = session
  const currentRevision = revision
  try {
    const result = await api('/api/tasks')
    if (currentSession !== session || currentRevision !== revision) return
    message('board-error')
    if (JSON.stringify(result.tasks) !== JSON.stringify(tasks)) {
      tasks = result.tasks
      renderTasks()
    }
  } catch (error) {
    if (currentSession === session) message('board-error', error.message)
  } finally {
    refreshing = false
  }
}

function taskById(id) {
  return tasks.find((task) => task.id === id)
}

function readyToDispatch(task) {
  return !task.line_id && ['backlog', 'todo', 'in_progress'].includes(task.status)
}

function needsReview(task) {
  return task.status === 'in_review' || (task.error && !['done', 'archived'].includes(task.status))
}

function shortDirectory(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function updateTime(value) {
  const date = new Date(value)
  const time = node('time')
  if (Number.isNaN(date.valueOf())) return time
  const sameDay = date.toDateString() === new Date().toDateString()
  time.textContent = new Intl.DateTimeFormat('zh-CN', sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'numeric', day: 'numeric' }).format(date)
  time.dateTime = date.toISOString()
  time.title = date.toLocaleString('zh-CN')
  return time
}

function taskCard(task, inbox = false) {
  const card = node('article', undefined, 'task-card')
  card.dataset.taskId = task.id
  const title = button(task.title, () => openDetail(task.id), 'card-title')
  const dot = node('span', undefined, 'priority-dot ' + task.priority)
  dot.setAttribute('aria-hidden', 'true')
  dot.title = priorities[task.priority]
  title.setAttribute('aria-description', priorities[task.priority] ?? '')
  title.prepend(dot)
  const meta = node('div', undefined, 'card-meta')
  const project = node('span', shortDirectory(task.project_dir), 'truncate')
  project.title = task.project_dir
  const assignment = [task.node_id, task.agent].filter(Boolean).join(' / ')
  meta.append(project, updateTime(task.updated_at))
  if (assignment) {
    const routing = node('span', assignment, 'assignment truncate')
    routing.title = assignment
    meta.append(routing)
  }
  card.append(title, meta)
  if (task.status === 'in_review' && (task.last_commit || task.summary_path)) {
    const review = node('div', undefined, 'card-review')
    if (task.last_commit) review.append(node('code', task.last_commit.slice(0, 7)))
    if (task.summary_path) {
      const path = node('code', task.summary_path, 'truncate')
      path.title = task.summary_path
      review.append(path)
    }
    card.append(review)
  }
  if (task.error && needsReview(task)) card.append(node('p', task.error, 'error card-error truncate'))
  const actions = node('div', undefined, 'card-actions')
  if (readyToDispatch(task)) {
    actions.append(taskButton(task, task.error ? '重新派活' : '派活', 'dispatch', 'quiet'))
  }
  if (inbox && needsReview(task)) {
    if (task.status === 'in_review' && task.line_id) actions.append(button('打回', () => openFeedback(task.id)))
    actions.append(taskButton(task, '验收完成', 'approve'))
  }
  if (actions.childElementCount) card.append(actions)
  return card
}

function renderTasks() {
  const review = tasks.filter(needsReview)
  message('review-count', review.length ? String(review.length) : '')
  if (view === 'board') {
    const board = get('board-view')
    const archived = get('board-filter').value === 'archived'
    board.classList.toggle('archived', archived)
    const lanes = archived ? [['archived', statuses.get('archived')]] : columns
    board.replaceChildren(...lanes.map(([status, label]) => {
      const matching = tasks.filter((task) => task.status === status)
      const lane = node('section', undefined, 'lane')
      lane.dataset.status = status
      lane.setAttribute('aria-label', label)
      const heading = node('div', undefined, 'lane-header')
      heading.append(node('h2', label), node('span', matching.length, 'count'))
      lane.append(heading, ...matching.map((task) => taskCard(task)))
      return lane
    }))
  } else {
    get('inbox-view').replaceChildren(...(review.length
      ? review.map((task) => taskCard(task, true))
      : [node('p', '暂无待处理任务', 'empty')]))
  }
  if (detailDialog.open) renderDetail()
}

function setView(value) {
  view = value
  sessionStorage.setItem(viewKey, view)
  showViews()
  renderTasks()
}

function setOptions(name, options, initial, manualLabel) {
  const input = createForm.elements[name]
  const previous = input.value
  const choices = [...new Map(options.map((choice) => [choice.id, choice])).values()]
  if (manualLabel) choices.push({ id: manual, label: manualLabel })
  input.replaceChildren(...choices.map(({ id, label }) => {
    const option = node('option', label ?? id)
    option.value = id
    return option
  }))
  input.value = choices.some(({ id }) => id === previous) ? previous : initial
  if (manualLabel) showManual(name)
}

function showManual(name) {
  const input = createForm.elements[name + 'Manual']
  const visible = createForm.elements[name].value === manual
  input.parentElement.hidden = !visible
  input.disabled = !visible
  input.required = visible
}

function pickerValue(name) {
  const input = createForm.elements[name]
  return input.value === manual ? createForm.elements[name + 'Manual'].value.trim() : input.value
}

function agentsHere() {
  const currentNode = pickerValue('nodeId')
  return catalog.agents.filter((agent) => !agent.nodeId || agent.nodeId === currentNode)
}

function updatePermissions() {
  const selected = agentsHere().find(({ id }) => id === pickerValue('agent'))
  const modes = selected?.permissionModes?.map((mode) => {
    if (typeof mode !== 'string') return mode
    return defaultModes.find(({ id }) => id === mode) ?? { id: mode }
  }) ?? defaultModes
  setOptions('permissionMode', [{ id: '', label: '默认' }, ...modes], '')
}

function updateAgents() {
  setOptions('agent', [{ id: '', label: '默认 Agent' }, ...agentsHere()], '', '手动输入…')
  updatePermissions()
}

function renderPickers() {
  const choices = catalog.workspaceRoots.map((id) => ({ id }))
  setOptions('projectDir', choices, choices[0]?.id ?? manual, '其他项目目录…')
  setOptions('nodeId', [{ id: 'local', label: '本机' }, ...catalog.nodes], 'local', '手动输入…')
  updateAgents()
  message('catalog-reason', catalog.reason)
}

function openCreate() {
  createForm.reset()
  message('create-error')
  renderPickers()
  createDialog.showModal()
}

function addDetailRow(label, item, literal = false) {
  if (!item) return
  const term = node('dt', label)
  const value = node('dd')
  if (item instanceof Node) value.append(item)
  else if (literal) value.append(node('code', item))
  else value.textContent = item
  get('detail-meta').append(term, value)
}

function showLine(task) {
  const container = get('detail-link')
  container.replaceChildren()
  container.hidden = !task.line_id
  if (!task.line_id) return
  const url = httpUrl(catalog.conclaveUiUrl ?? catalog.conclaveUrl)
  if (url) {
    url.hash = '/line/' + encodeURIComponent(task.line_id)
    container.append(externalLink(url, '在 Conclave 中打开'))
  } else {
    container.append(node('code', task.line_id))
  }
  const copy = button('复制 Line ID', async () => {
    try {
      await navigator.clipboard.writeText(task.line_id)
      copy.textContent = '已复制'
    } catch {
      message('detail-error', '无法访问剪贴板。Line ID：' + task.line_id)
    }
  })
  container.append(copy)
}

async function showSummary(task) {
  const key = JSON.stringify([task.id, task.summary_path, task.last_commit, task.updated_at])
  if (summaryKey === key) return
  summaryKey = key
  const container = get('detail-summary')
  container.hidden = true
  container.replaceChildren()
  if (!task.summary_path) return
  try {
    const { summary } = await api('/api/tasks/' + encodeURIComponent(task.id) + '/summary')
    if (summary && detailDialog.open && summaryKey === key) {
      container.append(node('h2', '摘要'), node('pre', summary))
      container.hidden = false
    }
  } catch (error) {
    if (detailDialog.open && summaryKey === key) {
      container.append(node('p', error.message, 'error'))
      container.hidden = false
    }
  }
}

function taskButton(task, label, action, className, body) {
  return button(label, (event) => void changeTask(task.id, action, body, event.currentTarget), className, pendingTasks.has(task.id))
}

function renderDetail() {
  const task = taskById(detailId)
  if (!task) return
  get('detail-heading').textContent = task.title
  get('detail-status').textContent = statuses.get(task.status)
  message('detail-description', task.description)
  get('detail-meta').replaceChildren()
  addDetailRow('项目目录', task.project_dir, true)
  addDetailRow('节点', task.node_id)
  addDetailRow('Agent', task.agent)
  addDetailRow('权限模式', task.permission_mode)
  addDetailRow('优先级', priorities[task.priority])
  addDetailRow('来源', task.source)
  const sourceUrl = httpUrl(task.external_url)
  if (sourceUrl) addDetailRow('来源链接', externalLink(sourceUrl, sourceUrl.href))
  addDetailRow('Commit', task.last_commit, true)
  addDetailRow('摘要路径', task.summary_path, true)
  addDetailRow('最近反馈', task.feedback)
  showLine(task)
  void showSummary(task)
  if (!get('detail-error').textContent && task.error) message('detail-error', task.error)
  const actions = get('detail-actions')
  actions.replaceChildren()
  if (task.status !== 'archived') actions.append(taskButton(task, '归档', 'archive', 'quiet'))
  if (task.status === 'todo' || task.status === 'archived') {
    actions.append(taskButton(task, '移至 Backlog', 'patch', undefined, { status: 'backlog' }))
  }
  if (task.status === 'backlog') {
    actions.append(taskButton(task, '移至 Todo', 'patch', undefined, { status: 'todo' }))
  }
  if (readyToDispatch(task)) actions.append(taskButton(task, '派活', 'dispatch', 'primary'))
  if (needsReview(task)) {
    if (task.status === 'in_review' && task.line_id) {
      actions.append(button('打回修改', () => openFeedback(task.id), undefined, pendingTasks.has(task.id)))
    }
    actions.append(taskButton(task, '验收完成', 'approve', readyToDispatch(task) ? undefined : 'primary'))
  }
}

function openDetail(id) {
  detailId = id
  message('detail-error')
  renderDetail()
  if (!detailDialog.open) detailDialog.showModal()
}

function openFeedback(id) {
  feedbackId = id
  feedbackForm.reset()
  get('feedback-title').textContent = taskById(id)?.title ?? ''
  message('feedback-error')
  feedbackDialog.showModal()
}

function saveTask(task) {
  tasks = [task, ...tasks.filter(({ id }) => id !== task.id)]
  renderTasks()
}

async function changeTask(id, action, body, clicked) {
  if (pendingTasks.has(id)) return false
  const currentSession = session
  pendingTasks.add(id)
  revision++
  if (clicked) clicked.disabled = true
  let errorId = 'board-error'
  if (action === 'feedback') errorId = 'feedback-error'
  else if (detailDialog.open && detailId === id) errorId = 'detail-error'
  message(errorId)
  const path = '/api/tasks/' + encodeURIComponent(id)
  try {
    const { task } = action === 'patch'
      ? await api(path, 'PATCH', body)
      : await api(path + '/' + action, 'POST', body)
    if (currentSession !== session) return false
    pendingTasks.delete(id)
    revision++
    saveTask(task)
    get('board-status').textContent = task.title + ' · ' + statuses.get(task.status)
    return true
  } catch (error) {
    if (currentSession === session) message(errorId, error.message)
    return false
  } finally {
    pendingTasks.delete(id)
    if (clicked) clicked.disabled = false
  }
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const value = get('token').value.trim()
  if (value) void connect(value)
})
get('logout').addEventListener('click', () => logOut())
get('board-tab').addEventListener('click', () => setView('board'))
get('inbox-tab').addEventListener('click', () => setView('inbox'))
get('board-filter').addEventListener('change', renderTasks)
get('new-task').addEventListener('click', openCreate)
for (const control of document.querySelectorAll('[data-close]')) {
  control.addEventListener('click', () => control.closest('dialog').close())
}

for (const name of pickerFields) {
  createForm.elements[name].addEventListener('change', () => showManual(name))
}
createForm.elements.nodeId.addEventListener('change', updateAgents)
createForm.elements.nodeIdManual.addEventListener('change', updateAgents)
createForm.elements.agent.addEventListener('change', updatePermissions)
createForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const currentSession = session
  const form = createForm.elements
  form.title.setCustomValidity(form.title.value.trim() ? '' : '请输入任务标题。')
  if (!form.title.reportValidity()) return
  const fields = Object.fromEntries([...pickerFields, 'permissionMode']
    .map((name) => [name, pickerValue(name)]).filter(([, value]) => value))
  const body = { ...fields, title: form.title.value.trim(), description: form.description.value.trim(), priority: form.priority.value }
  const fieldset = createForm.querySelector('fieldset')
  fieldset.disabled = true
  message('create-error')
  try {
    const { task } = await api('/api/tasks', 'POST', body)
    if (currentSession !== session) return
    revision++
    createDialog.close()
    saveTask(task)
    openDetail(task.id)
  } catch (error) {
    if (currentSession === session) message('create-error', error.message)
  } finally {
    fieldset.disabled = false
  }
})
createForm.elements.title.addEventListener('input', (event) => event.target.setCustomValidity(''))
detailDialog.addEventListener('close', () => {
  detailId = null
  summaryKey = null
})
feedbackForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const note = feedbackForm.elements.note
  note.setCustomValidity(note.value.trim() ? '' : '请输入修改意见。')
  if (!note.reportValidity()) return
  const fieldset = feedbackForm.querySelector('fieldset')
  fieldset.disabled = true
  try {
    if (await changeTask(feedbackId, 'feedback', { note: note.value.trim() })) feedbackDialog.close()
  } finally {
    fieldset.disabled = false
  }
})
feedbackForm.elements.note.addEventListener('input', (event) => event.target.setCustomValidity(''))

const savedToken = sessionStorage.getItem(tokenKey)
if (savedToken) void connect(savedToken)
else get('token').focus()
window.setInterval(() => {
  if (!document.hidden) void refreshTasks()
}, 5000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshTasks()
})
