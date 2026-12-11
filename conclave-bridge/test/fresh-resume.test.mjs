import assert from 'node:assert/strict'
import test from 'node:test'
import { createFreshResume, freshSettings, needsFresh, savedContext } from '../src/fresh-resume.mjs'

test('defaults to off, uses only reported fill at turn boundaries, and honors model and window overrides', () => {
  const high = { contextUsedTokens: 512000, contextWindowTokens: 1000000 }
  assert.equal(needsFresh(freshSettings({}), 'm', high, 'feedback'), false)
  const settings = freshSettings({ autoFreshResume: true })
  for (const action of ['feedback', 'rework', 'send-fixes']) assert.equal(needsFresh(settings, 'm', high, action), true)
  assert.equal(needsFresh(settings, 'm', high, 'running'), false)
  assert.equal(needsFresh(settings, 'm', { ...high, contextUsedTokens: null, inputTokens: 9999999 }, 'feedback'), false)
  assert.equal(needsFresh(settings, 'm', { ...high, contextUsedTokens: 511999 }, 'feedback'), false)
  assert.equal(needsFresh(freshSettings({ modelThresholds: { m: 3000 } }, settings), 'm', { contextUsedTokens: 3000 }, 'rework'), true)
  assert.equal(needsFresh(freshSettings({ windowRatio: 0.8 }, settings), 'm', { contextUsedTokens: 800, contextWindowTokens: 1000 }, 'feedback'), true)
  assert.equal(savedContext(512000, 1500), 510500)
  assert.equal(savedContext(null, 0), null)
  assert.equal(savedContext(0, null), null)
  assert.throws(() => freshSettings({ modelThresholds: { m: -1 } }), { status: 400 })
})

test('continues a completed Line in its own checkout with bounded sources and a stable external id', async () => {
  const source = { status: 'completed', id: 'r', line_id: 'l', workspace_path: '/isolated/wt' }
  const task = { id: 't', line_id: 'l', project_id: 'p' }, launches = [], links = []
  const fresh = createFreshResume({
    store: { getRunByLineId: () => source, getFreshSettings: () => freshSettings({}), vaultProject: () => ({}),
      reserveFresh: (_, before, prompt) => { assert.equal(before, null); return { prompt, upstream_json: '[]' } },
      linkFresh: (...args) => links.push(args) },
    core: { request: async (method) => { assert.equal(method, 'lines.index'); return { content: 'short index', indexPath: 'line.md', usage: {} } } },
    vault: { context: async () => ({ memory: 'pinned', understanding: 'project notes' }) },
    board: { createLine: async (_, options) => { launches.push(options); return { run: { id: 'new' } } } },
  })
  assert.equal(await fresh.open(task, 'feedback', 'fix'), null)
  await fresh.open(task, 'manual', 'fix')
  assert.deepEqual(links, [['r', 'new']])
  assert.match(launches[0].prompt, /MEMORY.md\npinned/)
  assert.match(launches[0].prompt, /understanding.md\nproject notes/)
  assert.match(launches[0].prompt, /short index/)
  assert.deepEqual(launches[0].resumeWorkspace, { path: '/isolated/wt', lineId: 'l' })
  assert.equal(launches[0].externalId, 'bridge:fresh:r')
})

test('migrates existing project runs and persists a pending comparison through database reopen', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { migrateKnowledge, knowledgeRecords } = await import('../src/knowledge-store.mjs')
  const file = join(await mkdtemp(join(tmpdir(), 'bridge-saved-context-')), 'state.sqlite')
  let db = new DatabaseSync(file)
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE tasks(id TEXT PRIMARY KEY);
    CREATE TABLE inbox_events(id TEXT PRIMARY KEY);
    CREATE TABLE task_runs(id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES ('p', 'Project A');
    INSERT INTO tasks VALUES ('t');
    INSERT INTO task_runs VALUES ('old'),('new');
  `)
  migrateKnowledge(db)
  const before = knowledgeRecords(db)
  assert.equal(before.getFreshSettings().autoFreshResume, false)
  assert.equal(before.vaultProject('p').vault_slug, 'Project-A-p')
  before.reserveFresh({ id: 'old' }, 512844, 'first request', ['/isolated/upstream/outputs'])
  assert.equal(before.reserveFresh({ id: 'old' }, 20, 'retry').prompt, 'first request')
  before.linkFresh('old', 'new')
  before.saveFreshSettings({ autoFreshResume: true, modelThresholds: { large: 900000 } })
  db.close()
  db = new DatabaseSync(file)
  try {
    const after = knowledgeRecords(db)
    db.exec("UPDATE projects SET name='New name' WHERE id='p'")
    assert.equal(after.vaultProject('p').vault_slug, 'Project-A-p')
    assert.deepEqual(after.getFreshSettings().modelThresholds, { large: 900000 })
    assert.equal(after.pendingFresh().length, 1)
    const [transition] = after.pendingFresh()
    assert.deepEqual(JSON.parse(transition.upstream_json), ['/isolated/upstream/outputs'])
    after.measureFresh(transition, 2844)
    assert.equal(after.pendingFresh().length, 0)
    assert.equal(db.prepare("SELECT saved_tokens_est FROM task_runs WHERE id='new'").get().saved_tokens_est, 510000)
    after.measureFresh(transition, 500)
    assert.equal(db.prepare("SELECT saved_tokens_est FROM task_runs WHERE id='new'").get().saved_tokens_est, 510000)
  } finally { db.close() }
})
