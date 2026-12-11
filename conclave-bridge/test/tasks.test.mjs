import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { readJson } from '../src/http.mjs'
import { createBridgeServer } from '../src/server.mjs'
import { openStore } from '../src/store.mjs'

const run = promisify(execFile)
const bin = fileURLToPath(new URL('../bin/conclave-bridge.mjs', import.meta.url))
const token = 'fixture-bridge-token'

async function listen(t, server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}`
}

async function fixture(t, { configure = () => ({}), runConclave, respond } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bridge-board-')))
  const workspace = join(root, 'workspace')
  const filename = join(root, 'state.sqlite')
  await mkdir(workspace)
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = openStore(filename)
  t.after(() => store.close())
  const calls = []
  const core = await listen(t, createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(404).end()
    calls.push({ path: request.url, method: request.method, token: request.headers.authorization, body: await readJson(request) })
    if (respond) await respond(response, calls.length)
    else response.end(JSON.stringify({ conversation: { id: 'line-1' } }))
  }))
  const config = {
    token, conclaveUrl: core, conclaveToken: 'fixture-core-token',
    workspaceRoots: [workspace], vaultDir: join(root, 'vaults'), conclaveHome: join(root, 'conclave'), ...configure(workspace),
  }
  const bridge = await listen(t, createBridgeServer({ store, config, runConclave }))
  async function api(path, { method = 'GET', body, authenticated = true } = {}) {
    const response = await fetch(`${bridge}${path}`, {
      method, headers: { ...(authenticated && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }
  const post = (path, body) => api(path, { method: 'POST', body })
  async function create(body = {}) {
    const result = await post('/api/tasks', { title: 'Review reconnect 🚀', projectDir: workspace, ...body })
    assert.equal(result.status, 201, JSON.stringify(result.data))
    return result.data.task
  }
  return { root, workspace, filename, config, calls, bridge, store, api, post, create }
}

test('HTTP board dispatches one Line, records Exit review, sends feedback, approves and archives', async (t) => {
  const sends = []
  const f = await fixture(t, { runConclave: async (argv, options) => { sends.push({ argv, options }) } })
  const task = await f.create({ description: 'Read this first.', agent: 'claude', permissionMode: 'acceptEdits',
    priority: 'high', externalUrl: 'https://example.com/issue/7' })
  assert.equal(task.status, 'backlog')
  const path = `/api/tasks/${task.id}`
  const edited = await f.api(path, { method: 'PATCH', body: { status: 'todo', title: 'Review reconnect 🚀 (updated)' } })
  assert.equal(edited.data.task.status, 'todo')
  assert.deepEqual((await f.api('/api/tasks?status=todo')).data.tasks, [edited.data.task])

  const dispatches = await Promise.all([f.post(`${path}/dispatch`), f.post(`${path}/dispatch`), f.post(`${path}/dispatch`)])
  assert.deepEqual(dispatches.map(({ status }) => status), [200, 200, 200])
  assert.equal(dispatches.filter(({ data }) => data.duplicate).length, 2)
  assert.equal(dispatches[0].data.task.status, 'in_progress')
  assert.equal(dispatches[0].data.task.line_id, 'line-1')
  assert.equal(dispatches[0].data.lineId, 'line-1')
  const entryFile = `.conclave/inbox/task-${task.id}.md`
  assert.deepEqual(f.calls, [{ path: '/api/lines', method: 'POST', token: 'Bearer fixture-core-token', body: {
    dir: f.workspace, entryFile, title: 'Review reconnect 🚀 (updated)', nodeId: 'local', agent: 'claude',
    permissionMode: 'acceptEdits', autoStart: true,
    origin: { source: 'bridge://task', externalId: `bridge:task:${task.id}`, url: task.external_url },
  } }])
  const entry = await readFile(join(f.workspace, entryFile), 'utf8')
  assert.match(entry, /# Review reconnect 🚀 \(updated\)\n\nRead this first\./)
  assert.ok(entry.includes(task.external_url))
  assert.deepEqual(await readdir(join(f.workspace, '.conclave', 'inbox')), [`task-${task.id}.md`])

  const summaryPath = '.conclave/lines/review-reconnect.md'
  await mkdir(join(f.workspace, '.conclave', 'lines'))
  await writeFile(join(f.workspace, summaryPath), '# Completed Work\n')
  const event = { event: 'line.exit', timestamp: 1796650000000, lineId: 'line-1',
    location: { commits: { to: 'a91c402' } }, artifacts: { lineIndex: summaryPath } }
  assert.deepEqual(await f.post('/hooks/conclave/exit', event), { status: 200, data: { deliveries: [] } })
  const [review] = (await f.api('/api/tasks?status=in_review')).data.tasks
  assert.equal(review.last_commit, 'a91c402')
  assert.equal(review.summary_path, summaryPath)
  assert.deepEqual(await f.api(`${path}/summary`), { status: 200, data: { summary: '# Completed Work\n' } })
  await f.post('/hooks/conclave/exit', event)
  assert.deepEqual((await f.api('/api/tasks?status=in_review')).data.tasks, [review])

  const note = 'Check this again; $HOME stays literal.'
  const feedback = await f.post(`${path}/feedback`, { note })
  assert.equal(feedback.data.task.status, 'in_progress')
  assert.equal(feedback.data.task.feedback, note)
  assert.equal(sends.length, 1)
  assert.deepEqual(sends[0].argv, ['conclave', 'send', 'line-1', '--', note])
  assert.equal(sends[0].options.cwd, f.workspace)
  assert.equal(sends[0].options.env.CONCLAVE_HOME, f.config.conclaveHome)
  await f.post('/hooks/conclave/exit', event)
  assert.deepEqual((await f.api('/api/tasks?status=in_review')).data.tasks, [])
  await f.post('/hooks/conclave/exit', { ...event, timestamp: event.timestamp + 1 })
  assert.equal((await f.post(`${path}/approve`)).data.task.status, 'done')
  assert.equal((await f.post(`${path}/archive`)).data.task.status, 'archived')

  const reopened = openStore(f.filename)
  try {
    assert.equal(reopened.getTaskByLineId('line-1').status, 'archived')
    assert.equal(reopened.getTask(task.id).feedback, note)
  } finally {
    reopened.close()
  }
})

test('an Exit received before the dispatch response binds one original Line for feedback', async (t) => {
  const calls = []
  const f = await fixture(t, { runConclave: async argv => { calls.push(argv) } })
  const task = await f.create()
  const event = { event: 'line.exit', lineId: 'external-line', timestamp: 7,
    origin: { externalId: 'bridge:task:' + task.id } }
  for (let i = 0; i < 2; i++) assert.equal((await f.post('/hooks/conclave/exit', event)).status, 200)
  const runs = (await f.api('/api/tasks/' + task.id + '/runs')).data.runs
  assert.deepEqual(runs.map(run => [run.line_id, run.role]), [['external-line', 'implement']])
  assert.equal((await f.post('/api/tasks/' + task.id + '/send-fixes', { note: 'Change the heading' })).status, 200)
  assert.deepEqual(calls, [['conclave', 'send', 'external-line', '--', 'Change the heading']])
})

test('board rejects project traversal and symlink escapes, including changes after creation', async (t) => {
  const f = await fixture(t)
  const outside = join(f.root, 'outside')
  await mkdir(outside)
  const link = join(f.workspace, 'escape')
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(outside, link, directoryLink)
  for (const projectDir of [`${f.workspace}/../outside`, link]) {
    assert.equal((await f.post('/api/tasks', { projectDir, title: 'Escape' })).status, 403)
  }
  const task = await f.create()
  await symlink(outside, join(f.workspace, '.conclave'), directoryLink)
  assert.equal((await f.post(`/api/tasks/${task.id}/dispatch`)).status, 403)
  assert.deepEqual(await readdir(outside), [])
  assert.deepEqual(f.calls, [])
})

test('board endpoints require a bearer token and agent discovery degrades without exposing credentials', async (t) => {
  const f = await fixture(t)
  for (const [method, path] of [['GET', '/api/tasks'], ['POST', '/api/tasks'], ['PATCH', '/api/tasks/id'],
    ...['dispatch', 'feedback', 'approve', 'archive'].map((action) => ['POST', `/api/tasks/id/${action}`]),
    ['GET', '/api/tasks/id/summary'], ['GET', '/api/conclave/agents'], ['POST', '/hooks/conclave/exit']]) {
    assert.equal((await f.api(path, { method, authenticated: false })).status, 401, `${method} ${path}`)
  }
  assert.equal((await f.api('/health', { authenticated: false })).status, 200)
  const discovered = await f.api('/api/conclave/agents')
  assert.equal(discovered.status, 200)
  assert.deepEqual(discovered.data.agents, [])
  assert.ok(discovered.data.reason)
  assert.deepEqual(discovered.data.workspaceRoots, [f.workspace])
  assert.ok(!JSON.stringify(discovered.data).includes(f.config.conclaveToken))
})

test('failed dispatch is visible and retryable while failed feedback keeps the review available', async (t) => {
  const f = await fixture(t, {
    respond(response, count) {
      if (count === 1) return response.writeHead(503).end(JSON.stringify({ error: 'Unavailable' }))
      response.end(JSON.stringify({ lineId: 'line-1' }))
    },
    runConclave() { throw new Error('fixture CLI error') },
  })
  const task = await f.create()
  const path = `/api/tasks/${task.id}`
  assert.equal((await f.post(`${path}/dispatch`)).status, 502)
  assert.match((await f.api('/api/tasks')).data.tasks[0].error, /503/)
  assert.equal((await f.post(`${path}/dispatch`)).data.task.error, null)
  await f.post('/hooks/conclave/exit', { event: 'line.exit', timestamp: 1, lineId: 'line-1' })
  assert.match((await f.post(`${path}/feedback`, { note: 'Continue' })).data.error, /fixture CLI error/)
  assert.equal((await f.api('/api/tasks')).data.tasks[0].status, 'in_review')
})

test('a draft imported by Core before dispatch is never treated as running', async (t) => {
  const f = await fixture(t, { respond(response, count) {
    const conversation = count === 1
      ? { id: 'line-1', draftText: '.conclave/inbox/task-test.md', sessionId: null }
      : { id: 'line-1', draftText: null, initialMessage: { phase: 'sent' } }
    response.end(JSON.stringify({ deduplicated: true, conversation }))
  } })
  const { id } = await f.create()
  const path = `/api/tasks/${id}/dispatch`
  assert.equal((await f.post(path)).status, 502)
  const [draft] = (await f.api('/api/tasks')).data.tasks
  assert.equal(draft.status, 'backlog')
  assert.equal(draft.line_id, null)
  assert.match(draft.error, /draft/i)
  assert.equal((await f.post(path)).data.task.status, 'in_progress')
  assert.equal(f.calls[0].body.origin.externalId, f.calls[1].body.origin.externalId)
})

test('connectors can capture webhooks, GitHub issues and feeds as deduplicated cards before dispatch', async (t) => {
  const f = await fixture(t, { configure: (workspace) => ({ connectors: {
    webhook: { dir: workspace, taskStatus: 'backlog' },
    github: { dir: workspace, taskStatus: 'todo' },
    rss: { dir: workspace, kind: 'rss' },
  } }) })
  const webhook = { externalId: 'id', title: 'Webhook card' }
  const git = { issue: { title: 'GitHub card', number: 1, html_url: 'https://github.com/org/repo/issues/1' } }
  const feed = { xml: '<rss><channel><item><guid>id</guid><title>Feed card</title></item></channel></rss>' }
  assert.equal((await f.post('/hooks/intake/webhook', webhook)).data.task.status, 'backlog')
  assert.equal((await f.post('/hooks/intake/webhook', webhook)).data.duplicate, true)
  assert.equal((await f.post('/hooks/intake/github', git)).data.task.status, 'todo')
  assert.equal((await f.post('/hooks/intake/rss', feed)).data.tasks[0].task.status, 'backlog')
  assert.equal((await f.post('/hooks/intake/rss', feed)).status, 200)
  assert.equal((await f.api('/api/tasks')).data.tasks.length, 3)
  assert.deepEqual(f.calls, [])
})

test('an older database opens with the tasks migration and CLI commands share the board', async (t) => {
  const f = await fixture(t)
  const state = join(f.root, 'before-board.sqlite')
  const old = new DatabaseSync(state)
  old.exec(`CREATE TABLE intake_items (external_id TEXT PRIMARY KEY, source TEXT, title TEXT, entry_file TEXT,
    line_id TEXT, status TEXT, error TEXT, created_at TEXT);
    INSERT INTO intake_items (external_id, title) VALUES ('legacy', 'Prior intake');`)
  old.close()
  const config = join(f.root, 'bridge.json')
  await writeFile(config, JSON.stringify(f.config))
  async function cli(...args) {
    const { stdout } = await run(process.execPath, [bin, ...args, '--state', state])
    return JSON.parse(stdout)
  }
  const { task } = await cli('new-task', '--title', 'From CLI', '--dir', f.workspace, '--agent', 'claude', '--node', 'local', '--config', config)
  assert.deepEqual(await cli('tasks', '--status', 'backlog'), [task])
  assert.equal((await cli('dispatch', task.id, '--config', config)).lineId, 'line-1')
  assert.equal((await cli('dispatch', task.id, '--config', config)).duplicate, true)
  assert.equal(f.calls.length, 1)
  const upgraded = openStore(state)
  try {
    assert.equal(upgraded.getIntake('legacy').title, 'Prior intake')
    assert.equal(upgraded.getTask(task.id).status, 'in_progress')
  } finally {
    upgraded.close()
  }
  await assert.rejects(run(process.execPath, [bin, 'start', '--host', '0.0.0.0']), /only listens on 127\.0\.0\.1/)
})

test('bridge package has no dependencies', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(Object.keys(manifest[key] ?? {}), [])
  }
})

test('worktree entries carry routing and a readable brief, and projects and run history survive reopening', async (t) => {
  const f = await fixture(t)
  const { data: { project } } = await f.post('/api/projects', { name: 'Compiler', projectDir: f.workspace })
  const { data: { task } } = await f.post('/api/tasks', { title: 'Independent checkout', description: 'Keep this brief.',
    projectId: project.id, branch: 'HEAD', model: 'fixture-model', effort: 'high', useWorktree: true, referencePaths: [f.workspace] })
  const response = await f.post(`/api/tasks/${task.id}/dispatch`)
  assert.equal(response.status, 200, JSON.stringify(response.data))
  const [run] = (await f.api(`/api/tasks/${task.id}/runs`)).data.runs
  assert.equal(run.line_id, response.data.lineId)
  assert.equal(run.role, 'implement')
  assert.equal(run.model, 'fixture-model')
  const vault = (await f.api('/api/projects/' + project.id + '/vault')).data.root
  assert.ok(vault.startsWith(join(f.root, 'vaults') + '/'))
  assert.deepEqual(f.calls[0].body.referencePaths, [f.workspace, vault])
  assert.equal(f.calls[0].body.worktree, true)
  assert.match(f.calls[0].body.prompt, /Keep this brief/)
  assert.equal(f.calls[0].body.effort, 'high')
  assert.equal(f.calls[0].body.branch, 'HEAD')
  const reopened = openStore(f.filename)
  try {
    assert.equal(reopened.listProjects()[0].name, 'Compiler')
    assert.equal(reopened.getTask(task.id).project_id, project.id)
    assert.equal(reopened.listRuns(task.id)[0].line_id, run.line_id)
  } finally { reopened.close() }
})

test('SSE signals committed mutations and inbox bulk archive and restore operate on saved events', async (t) => {
  const f = await fixture(t)
  const first = f.store.addInbox({ key: 'a', kind: 'in_review', title: 'Review A' })
  const second = f.store.addInbox({ key: 'b', kind: 'in_review', title: 'Review B' })
  assert.equal((await f.api('/api/events', { authenticated: false })).status, 401)
  const controller = new AbortController()
  const events = await fetch(`${f.bridge}/api/events`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
  const reader = events.body.getReader()
  try {
    assert.equal(events.headers.get('content-type'), 'text/event-stream')
    assert.match(new TextDecoder().decode((await reader.read()).value), /"ready"/)
    const ids = [first.id, second.id]
    assert.equal((await f.post('/api/inbox/bulk', { ids, action: 'archive' })).status, 200)
    assert.match(new TextDecoder().decode((await reader.read()).value), /"changed"/)
    assert.deepEqual((await f.api('/api/inbox')).data.events, [])
    assert.equal((await f.api('/api/inbox?view=archived')).data.events.length, 2)
    await f.post('/api/inbox/bulk', { ids, action: 'restore' })
    await f.post(`/api/inbox/${first.id}/snooze`, { until: Date.now() + 60000 })
    assert.equal((await f.api('/api/inbox?view=snoozed')).data.events[0].id, first.id)
    assert.equal((await f.api('/api/inbox')).data.events[0].id, second.id)
  } finally {
    controller.abort()
    await reader.cancel().catch(() => {})
  }
})
