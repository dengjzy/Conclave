import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createCoreSync, syncConversation } from '../src/core-sync.mjs'
import { openStore } from '../src/store.mjs'

function fixture(t) {
  const store = openStore()
  t.after(() => store.close())
  const task = store.createTask({ title: 'Build', projectDir: '/workspace', model: 'chosen', useWorktree: true })
  const run = store.createRun({ taskId: task.id, lineId: 'line' })
  return { store, task, run }
}

test('version-zero migration preserves exit history and backfills historical implementation runs once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-migration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE tasks (
    id TEXT PRIMARY KEY, title TEXT, description TEXT, status TEXT CHECK(status IN ('todo','in_review')),
    priority TEXT, project_dir TEXT, node_id TEXT, agent TEXT, permission_mode TEXT,
    line_id TEXT, source TEXT, external_id TEXT, external_url TEXT, summary_path TEXT,
    last_commit TEXT, feedback TEXT, error TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO tasks VALUES ('old','Build','','in_review','low','/workspace','local','claude','ask','line',
      'manual','external',NULL,'.conclave/lines/line.md','abc','note',NULL,'2026-01-01','2026-01-02');
    CREATE TABLE task_exits(task_id TEXT REFERENCES tasks(id), event_key TEXT, occurred_at INTEGER, UNIQUE(task_id,event_key));
    INSERT INTO task_exits VALUES ('old','existing',9);`)
  db.close()
  for (let i = 0; i < 2; i++) {
    const store = openStore(file)
    try {
      const [run] = store.listRuns('old')
      assert.equal(store.listRuns('old').length, 1)
      assert.deepEqual([run.role, run.commit_to, run.status, run.started_at], ['implement','abc','completed','2026-01-01'])
      assert.equal(store.getTask('old').feedback, 'note')
      assert.equal(store.taskExitMarker('old'), 1)
      assert.equal(store.patchTaskStatus('old', 'blocked').status, 'blocked')
    } finally { store.close() }
  }
})

test('queued idle is distinct from a completed turn, direct request data survives replays and snooze', async (t) => {
  const { store, task, run } = fixture(t)
  const items = []
  const usage = { inputTokens: 600, outputTokens: 15, totalTokens: 615, turns: 1, contextUsedTokens: null, contextWindowTokens: null }
  const rpc = async (method, params) => {
    assert.equal(params.id, 'line')
    if (method === 'conversations.watchChat') return { items }
    if (method === 'conversations.unwatchChat') return {}
    if (method === 'lines.index') return { slug: 'line', outputsDir: '/worktree/.conclave/outputs/line', usage }
    if (method === 'conversations.branches') return [{ path: '/worktree', startCommit: 'base', resolvedCommit: 'base' }]
    assert.fail(method)
  }
  const snapshot = (chat) => syncConversation({ id: 'line', workspacePath: '/worktree', chat }, store, rpc)
  assert.equal(await snapshot({ turn: 'idle' }), false)
  const doing = { tool: 'Read', title: 'Inspect' }
  await snapshot({ turn: 'running', doing })
  assert.deepEqual(JSON.parse(store.getRun(run.id).doing_json), doing)
  const approval = { requestId: 'r', kind: 'approval', title: 'Allow?', decisions: ['allow','deny'] }
  items.push({ ...approval, choices: [{ id: 'yes', label: 'Allow' }] })
  await snapshot({ turn: 'awaiting', request: approval })
  const [event] = store.listInbox()
  assert.deepEqual(JSON.parse(event.payload_json).request.choices, items[0].choices)
  store.changeInbox(event.id, 'snooze', 123456)
  await snapshot({ turn: 'awaiting', request: approval })
  assert.equal(store.listInbox('snoozed').length, 1)
  const question = { requestId: 'q', kind: 'question', title: 'Direction?' }
  items.push({ ...question, questions: [{id:'direction', options:[{label:'left'}]}] })
  await snapshot({ turn: 'awaiting', request: question })
  assert.equal(store.listInbox().length, 2)
  assert.equal(JSON.parse(store.listInbox()[0].payload_json).request.questions[0].id, 'direction')
  items.push({ kind: 'turn', id: 't1', stageId: 's1', state: 'completed' })
  await snapshot({ turn: 'idle' })
  assert.equal(store.getTask(task.id).status, 'in_review')
  assert.equal(store.getRun(run.id).workspace_path, '/worktree')
  assert.deepEqual(JSON.parse(store.getRun(run.id).usage_json), usage)
  assert.deepEqual([store.getRun(run.id).commit_from, store.getRun(run.id).commit_to], ['base','base'])
  await snapshot({ turn: 'idle' })
  assert.equal(store.listInbox().filter(event => event.kind === 'in_review').length, 1)
})

test('failed review never advances implementation and alarms are idempotent', async (t) => {
  const { store, task } = fixture(t)
  const review = store.createRun({ taskId: task.id, lineId: 'review', role: 'review', nodeId: 'other', model: 'reviewer' })
  const stopped = { id: 'review', lastExit: { code: 9, at: 1234 } }
  await syncConversation(stopped, store, () => assert.fail())
  await syncConversation(stopped, store, () => assert.fail())
  assert.equal(store.getTask(task.id).line_id, 'line')
  assert.equal(store.getTask(task.id).status, 'in_progress')
  assert.equal(store.getRun(review.id).status, 'failed')
  assert.deepEqual(store.listInbox().map(e => e.kind), ['run_failed'])
})

test('projects, bulk inbox changes and due wakeups are transactional', t => {
  const { store, task } = fixture(t)
  const p = store.createProject({ name: 'work', projectDir: '/workspace' })
  store.updateTask(task.id, { project_id: p.id })
  assert.equal(store.updateProject(p.id, { name: 'renamed' }).name, 'renamed')
  assert.ok(store.deleteProject(p.id))
  assert.equal(store.getTask(task.id).project_id, null)
  const event = store.addInbox({ key: 'test', kind: 'info', title: 'note' })
  assert.throws(() => store.bulkInbox([event.id, 'missing'], 'archive'), /not found/)
  assert.equal(store.getInbox(event.id).state, 'inbox')
  store.changeInbox(event.id, 'snooze', 200)
  assert.equal(store.wakeSnoozed(199), 0)
  assert.equal(store.wakeSnoozed(200), 1)
})

async function eventually(lookup) {
  for (let i = 0; i < 100; i++) {
    if (lookup()) return
    await delay(5)
  }
  assert.fail('Timed out waiting for state')
}

test('reconnects, reconciles a missed completion, and rejects uncertain in-flight mutations without replay', async t => {
  const { store, run } = fixture(t)
  let chat = { turn: 'running' }
  let socket
  const sent = []
  class Socket extends EventTarget {
    readyState = 1
    send(data) {
      const { id, method } = JSON.parse(data)
      sent.push(method)
      if (method === 'conversations.send') return
      const result = {
        'conversations.list': [{id:'line', chat}],
        'conversations.watchChat': { items:[{kind:'turn', state:'completed', stageId:'stage', id:'turn'}] },
        'conversations.unwatchChat': {},
        'lines.index': {slug:'line', outputsDir:'/work/.conclave/outputs/line'},
        'conversations.branches': [],
      }[method]
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({id,result}) })))
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')) }
  }
  const sync = createCoreSync({store, retryMs: 5,
    resolveConnection: async () => ({url:'http://127.0.0.1:1', token:'test'}),
    connect: url => {
      assert.equal(url.protocol, 'ws:')
      assert.equal(url.searchParams.get('token'), 'test')
      socket = new Socket()
      queueMicrotask(() => socket.dispatchEvent(new Event('open')))
      return socket
    },
  })
  try {
    await assert.rejects(sync.request('conversations.send'), { code:'CORE_OFFLINE' })
    sync.start()
    await eventually(() => store.getRun(run.id).status === 'running')
    const mutation = sync.request('conversations.send', {id:'line', text:'fix'})
    socket.close()
    await assert.rejects(mutation, {code:'CORE_DISCONNECTED'})
    chat = {turn:'idle'}
    await eventually(() => store.getRun(run.id).status === 'completed')
    socket.close()
    await eventually(() => sent.filter(m => m === 'conversations.list').length === 3)
    assert.equal(store.listInbox().length, 1)
    assert.equal(sent.filter(m => m === 'conversations.send').length, 1)
  } finally { await sync.close() }
})
