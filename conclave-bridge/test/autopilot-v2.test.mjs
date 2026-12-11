import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startAutopilot, validateJob } from '../src/autopilot.mjs'
import { openStore } from '../src/store.mjs'

test('Autopilot v2 persists configuration, sends a runbook without a card and survives restarts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ccb-autopilot-v2-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'weekly.md'), '# real prompt')
  const file = join(root, 'state.sqlite')
  const initialJob = validateJob(
    { id: 'weekly', projectDir: root, title: 'Weekly', mode: 'run_only', runbook_path: 'weekly.md', cron: '0 8 * * 1' },
    [root],
  )
  let state = openStore(file)
  const calls = []
  let reconnecting = false
  const now = () => new Date(2026, 11, 10, 9, 0)
  const core = {
    request: async (method, params) => {
      calls.push([method, params])
      if (method === 'lines.create') return { conversation: { id: 'run-only-line' } }
      if (method === 'conversations.get') {
        if (reconnecting) {
          reconnecting = false
          throw Object.assign(new Error('Core is connecting'), { code: 'CORE_OFFLINE' })
        }
        return { id: 'run-only-line', lastExit: { code: 0 } }
      }
      if (method === 'conversations.watchChat') return { items: [{ kind: 'turn', state: 'completed' }] }
      return {}
    },
  }
  async function start() {
    const scheduler = startAutopilot({ autopilots: [initialJob], store: state, workspaceRoots: [root], now, core })
    await scheduler.tick()
    return scheduler
  }
  let scheduler = await start()
  let occurrence
  try {
    const run = await scheduler.runNow('weekly')
    occurrence = run.occurrence
    assert.equal(run.line_id, 'run-only-line')
    assert.equal(calls[0][1].prompt, '# real prompt')
    assert.equal(state.listTasks().length, 0)
    state.saveAutopilot({ ...initialJob, title: 'New name', mode: 'create_task' })
  } finally {
    await scheduler.close()
    state.close()
  }
  state = openStore(file)
  reconnecting = true
  scheduler = await start()
  try {
    assert.equal(state.getOccurrence(occurrence).status, 'completed')
    assert.equal(state.getAutopilot('weekly').consecutiveFailures, 0)
    assert.equal(state.listInbox().length, 0)
    assert.equal(state.getAutopilot('weekly').title, 'New name')
    state.deleteAutopilot('weekly')
  } finally {
    await scheduler.close()
    state.close()
  }
  state = openStore(file)
  scheduler = await start()
  try {
    assert.equal(state.listAutopilots().length, 0)
  } finally {
    await scheduler.close()
    state.close()
  }
})

test('failed dispatches trip the persisted circuit once; re-enabling resets it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ccb-autopilot-circuit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const job = validateJob({ id: 'poll', cron: '0 8 * * 1', title: 'Poll', projectDir: root, prompt: 'Read' }, [root])
  const store = openStore()
  const board = {
    createTask: (task) => task,
    dispatchTask: () => {
      throw new Error('node offline')
    },
  }
  const scheduler = startAutopilot({
    autopilots: [job],
    store,
    board,
    now: () => new Date(2026, 11, 10),
    onError: () => {},
  })
  try {
    for (let i = 0; i < 3; i++) assert.equal((await scheduler.runNow('poll')).status, 'failed')
    assert.equal(store.getAutopilot('poll').consecutiveFailures, 3)
    assert.equal(store.getAutopilot('poll').enabled, false)
    assert.deepEqual(
      store.listInbox().map((e) => e.kind),
      ['autopilot_disabled'],
    )
    store.saveAutopilot({ ...store.getAutopilot('poll'), enabled: true })
    assert.equal(store.getAutopilot('poll').consecutiveFailures, 0)
  } finally {
    await scheduler.close()
    store.close()
  }
})

test('Markdown runbook follows path protections and cannot dispatch through symlinks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ccb-runbook-path-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await symlink(join(root, 'elsewhere'), join(root, 'link.md'))
  const job = validateJob({ id: 'poll', cron: '0 8 * * 1', title: 'Poll', projectDir: root, runbook_path: 'link.md' }, [
    root,
  ])
  assert.throws(() => validateJob({ ...job, runbook_path: '../other.md' }, [root]), /runbook path/)
  const store = openStore()
  const scheduler = startAutopilot({
    autopilots: [job],
    store,
    workspaceRoots: [root],
    board: {},
    now: () => new Date(2026, 11, 10),
    onError: () => {},
  })
  try {
    assert.match((await scheduler.runNow('poll')).error, /symlink/)
    assert.equal(store.listTasks().length, 0)
  } finally {
    await scheduler.close()
    store.close()
  }
})

test('out-of-order completion never clears a newer failure and re-enabling starts a new counter', () => {
  const store = openStore()
  try {
    const job = {
      id: 'lab',
      title: 'Lab',
      projectDir: '/workspace',
      cron: '0 9 * * *',
      mode: 'run_only',
      enabled: true,
      failureLimit: 2,
    }
    store.saveAutopilot(job)
    const record = (key) => {
      const lease = store.claimAutopilot(job.id, key, 0)
      store.recordDispatched(key, lease, key, null)
    }
    record('earlier')
    record('later')
    store.settleAutopilot('later', 'failed')
    store.settleAutopilot('earlier', null)
    assert.equal(store.getAutopilot('lab').consecutiveFailures, 1)
    record('another')
    store.settleAutopilot('another', 'another failure')
    assert.equal(store.getAutopilot('lab').enabled, false)
    store.saveAutopilot(job)
    assert.equal(store.getAutopilot('lab').consecutiveFailures, 0)
    assert.equal(store.getAutopilot('lab').lastError, null)
    record('last')
    store.settleAutopilot('last', 'fresh failure')
    assert.equal(store.getAutopilot('lab').consecutiveFailures, 1)
    assert.equal(store.getAutopilot('lab').enabled, true)
  } finally {
    store.close()
  }
})
