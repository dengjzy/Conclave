import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCron, startAutopilot } from '../src/autopilot.mjs'
import { createBoard } from '../src/board.mjs'
import { discoverConclaveAgents, readConclaveUiUrl } from '../src/conclave.mjs'
import { prepareConfig } from '../src/config.mjs'
import { openStore } from '../src/store.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'conclave-bridge-autopilot-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  const conclaveHome = join(root, 'core-home')
  await Promise.all([workspace, outside, conclaveHome].map((directory) => mkdir(directory)))
  const job = { id: 'daily-review', cron: '0 9 * * *', title: 'Daily review', prompt: 'Review this project.',
    projectDir: workspace, nodeId: 'local', agent: 'pi', permissionMode: 'ask' }
  return { root, workspace, outside, conclaveHome, job }
}

test('cron handles lists, ranges, steps and the cron calendar day rule', () => {
  const matches = parseCron('0,15-30/5 9-11 10 12 0,7')
  assert.equal(matches(new Date(2026, 11, 10, 9, 20)), true)
  assert.equal(matches(new Date(2026, 11, 13, 11, 30)), true)
  assert.equal(matches(new Date(2026, 11, 14, 11, 30)), false)
  assert.equal(matches(new Date(2026, 11, 13, 11, 31)), false)
  assert.equal(matches(new Date(2026, 10, 10, 9, 20)), false)
  const everyFiveMinutesOnMonday = parseCron('*/5 * * * 1')
  assert.equal(everyFiveMinutesOnMonday(new Date(2026, 11, 14, 11, 5)), true)
  assert.equal(everyFiveMinutesOnMonday(new Date(2026, 11, 13, 11, 5)), false)
  for (const invalid of ['* * * *', '60 * * * *', '*/0 * * * *', '20-10 * * * *', '* * * * 8']) {
    assert.throws(() => parseCron(invalid), /cron/i)
  }
})

test('Autopilot validates its configuration and rejects projects outside allowed workspace roots', async (t) => {
  const { workspace, outside, conclaveHome, job } = await fixture(t)
  const config = { workspaceRoots: [workspace], conclaveHome }
  const throughLink = join(workspace, 'link')
  await symlink(outside, throughLink, process.platform === 'win32' ? 'junction' : 'dir')
  const prepare = (...autopilots) => prepareConfig({ ...config, autopilots })
  assert.equal(prepare(job).autopilots[0].enabled, true)
  assert.throws(() => prepare(job, { ...job }), /unique IDs/)
  assert.throws(() => prepare({ ...job, cron: 'every morning' }), /five fields/)
  for (const field of ['permissionMode', 'agent', 'nodeId']) {
    assert.throws(() => prepare({ ...job, [field]: true }), new RegExp(field))
  }
  assert.throws(() => prepare({ ...job, enabled: 'false' }), /enabled/)
  for (const projectDir of [outside, throughLink, `${workspace}/../outside`]) {
    assert.throws(() => prepare({ ...job, projectDir }), /Autopilot daily-review/)
  }
  assert.throws(() => prepareConfig({ ...config, autopilots: {} }), /must be an array/)
  assert.throws(() => prepareConfig({ ...config, autopilots: null }), /must be an array/)
})

test('Autopilot dispatches once per local minute and deduplicates against reopened SQLite', async (t) => {
  const { root, workspace, conclaveHome, job } = await fixture(t)
  const entries = []
  const core = createServer(async (request, response) => {
    const chunks = []
    for await (const part of request) chunks.push(part)
    entries.push({ method: request.method, url: request.url, body: JSON.parse(Buffer.concat(chunks)) })
    response.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ lineId: `line-${entries.length}` }))
  })
  await new Promise((resolve) => core.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => core.close(resolve)))
  const conclaveUrl = `http://127.0.0.1:${core.address().port}`
  const config = prepareConfig({ workspaceRoots: [workspace], conclaveHome, conclaveUrl,
    autopilots: [job, { ...job, id: 'disabled', enabled: false }] })
  const statePath = join(root, 'state.sqlite')
  let date = new Date(2026, 11, 10, 8, 59)
  const errors = []
  async function withScheduler(run) {
    const store = openStore(statePath)
    const board = createBoard({ ...config, store })
    const scheduler = startAutopilot({ ...config, board, store, now: () => date, onError: (error) => errors.push(error) })
    try {
      await run(scheduler, store)
    } finally {
      await scheduler.close()
      store.close()
    }
  }

  await withScheduler(async ({ tick }, store) => {
    await tick()
    assert.equal(entries.length, 0)
    date = new Date(2026, 11, 10, 9, 0, 5)
    await Promise.all([tick(), tick()])
    assert.deepEqual(errors, [])
    assert.equal(entries.length, 1)
    const task = store.getTaskByExternalId('autopilot:daily-review:2026-12-10T09:00')
    assert.equal(task.status, 'in_progress')
    assert.equal(task.source, 'autopilot')
    assert.equal(task.line_id, 'line-1')
    assert.deepEqual({ method: entries[0].method, url: entries[0].url, mode: entries[0].body.permissionMode },
      { method: 'POST', url: '/api/lines', mode: 'ask' })
  })
  date = new Date(2026, 11, 10, 9, 0, 55)
  await withScheduler(async ({ tick }, store) => {
    await tick()
    assert.equal(store.listTasks().length, 1)
    assert.equal(entries.length, 1)
    date = new Date(2026, 11, 11, 9, 0)
    await tick()
    assert.equal(store.listTasks().length, 2)
    assert.equal(entries.length, 2)
  })
  assert.deepEqual(errors, [])
})

test('closing an Autopilot waits for dispatch to finish and prevents another tick', async () => {
  const started = Promise.withResolvers()
  const dispatch = Promise.withResolvers()
  let dispatches = 0
  const store = openStore()
  const scheduler = startAutopilot({
    autopilots: [{ id: 'poll', cron: '* * * * *', title: 'Poll', prompt: 'Poll' }],
    board: {
      createTask: (task) => task,
      async dispatchTask() {
        dispatches += 1
        started.resolve()
        await dispatch.promise
        return {lineId: 'poll-line'}
      },
    },
    store,
  })
  await started.promise
  let closed = false
  const closing = scheduler.close().then(() => { closed = true })
  await scheduler.tick()
  assert.equal(closed, false)
  dispatch.resolve()
  await closing
  assert.equal(dispatches, 1)
  store.close()
})

test('Conclave discovery degrades without credentials and exposes a safe UI address', async (t) => {
  const { conclaveHome } = await fixture(t)
  const config = { conclaveHome, conclaveUrl: 'http://127.0.0.1:1/?token=private' }
  assert.deepEqual(await discoverConclaveAgents(config), {
    agents: [], nodes: [], reason: 'Local Conclave endpoint is unavailable',
  })
  assert.equal(await readConclaveUiUrl(config), 'http://127.0.0.1:1/conclave')
  await writeFile(join(conclaveHome, 'conclave.json'), JSON.stringify({ uiUrl: 'http://localhost:1234/ui?token=private#old' }))
  assert.equal(await readConclaveUiUrl(config), 'http://localhost:1234/ui')
  await writeFile(join(conclaveHome, 'conclave.json'), JSON.stringify({ uiUrl: 'https://username:password@example.com/' }))
  assert.equal(await readConclaveUiUrl(config), 'http://127.0.0.1:1/conclave')
})
