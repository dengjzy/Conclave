import assert from 'node:assert/strict'
import test from 'node:test'
import { createDag } from '../src/dag.mjs'
import { createProjectKnowledge } from '../src/project-knowledge.mjs'
import { openStore } from '../src/store.mjs'
import { createWorkbenchRoutes } from '../src/workbench-routes.mjs'

function retryFixture(t) {
  const store = openStore()
  t.after(() => store.close())
  const task = store.createTask({ title: 'Index', projectDir: '/workspace' })
  const create = (lineId, role, extra) => store.createRun({ taskId: task.id, role, lineId, ...extra })
  function fail(run) {
    store.settleRun(run.id, { error: 'interrupted', turnKey: run.id })
    return store.listInbox().find(event => event.run_id === run.id && event.kind === 'run_failed')
  }
  const retry = dependencies => {
    const route = createWorkbenchRoutes({ store, ...dependencies })
    return event => route({ path: '/api/inbox/' + event.id + '/retry', method: 'POST' })
  }
  return { store, task, create, fail, retry }
}

test('a failed review retries the saved reviewer and archives just that alert after launch', async t => {
  const { store, task, create, fail, retry } = retryFixture(t)
  const implementation = create('i', 'implement')
  store.settleRun(implementation.id, { turnKey: 'one' })
  const event = fail(create('r', 'review', { nodeId: 'review-node', agent: 'pi', model: 'review-model' }))
  let ready = false, attempts = 0
  const launch = retry({ board: { reviewTask: async (card, options) => {
    attempts++
    assert.equal(card.line_id, 'i')
    assert.deepEqual(options, { nodeId: 'review-node', agent: 'pi', model: 'review-model' })
    if (!ready) throw new Error('offline')
    return create('r2', 'review')
  } } })
  await assert.rejects(launch(event), /offline/)
  assert.equal(store.getInbox(event.id).state, 'inbox')
  ready = true
  assert.equal((await launch(event)).event.state, 'archived')
  await launch(event)
  assert.equal(attempts, 2)
  assert.deepEqual(store.listRuns(task.id).map(run => run.role), ['implement','review','review'])
  assert.ok(store.listInbox().some(item => item.kind === 'in_review'))
})

test('retrying distillation reuses the accepted source and topic and links the replacement run', async t => {
  const { store, task, create, fail, retry } = retryFixture(t)
  const project = store.createProject({ name: 'Compiler', projectDir: '/workspace' })
  store.updateTask(task.id, { project_id: project.id })
  const implementation = create('i', 'implement')
  store.settleRun(implementation.id, { turnKey: 'one' })
  store.patchTaskStatus(task.id, 'done')
  store.reserveDistill(implementation.id, 'compiler')
  const first = create('s', 'distill', { agent: 'pi', model: 'summarizer' })
  store.linkDistill(implementation.id, first.id)
  const event = fail(first)
  const core = { request: async (method, params) => {
    assert.deepEqual([method, params.id], ['lines.index', 'i'])
    return { content: 'Accepted index' }
  } }
  const board = { createLine: async (card, options) => {
    assert.equal(card.id, task.id)
    assert.equal(options.role, 'distill')
    assert.match(options.prompt, /Topic: compiler/)
    assert.match(options.prompt, /Accepted index/)
    assert.equal(options.options.model, 'summarizer')
    assert.ok(options.externalId.endsWith(':retry:' + first.id))
    return { run: create('s2', 'distill') }
  } }
  const knowledge = createProjectKnowledge({ store, board, core, settings: { vaultDir: '/isolated-vaults' } })
  const result = await retry({ knowledge })(event)
  assert.equal(result.event.state, 'archived')
  assert.equal(store.getTask(task.id).line_id, 'i')
  assert.equal(store.distillForRun(store.getRunByLineId('s2').id).source_run, implementation.id)
})

test('a failed Council speaker resumes its checkpoint using the original role exactly once', async t => {
  const { store, task, create, fail, retry } = retryFixture(t)
  const first = create('first', 'council', { agent: 'claude' })
  const second = create('second', 'council', { agent: 'pi' })
  store.settleRun(first.id, { turnKey: 'complete' })
  const event = fail(second)
  const completed = [{ member: 'claude', runId: first.id, lineId: first.line_id, text: 'Proposed' }]
  store.updateDagTask(task.id, { status: 'blocked', council_config_json: JSON.stringify({
    mode: 'relay', members: [{ agent: 'claude' }, { agent: 'pi' }],
  }), checkpoint_json: JSON.stringify({ completed, pending: second.id, attempt: 0 }) })
  const board = { createLine: async (_, options) => {
    assert.equal(options.role, 'council')
    assert.equal(options.options.agent, 'pi')
    assert.match(options.externalId, /:1:1$/)
    return { run: create('replacement', 'council', { agent: 'pi' }) }
  } }
  const dag = createDag({ store, board, core: {}, onChange() {} })
  try {
    const launch = retry({ dag })
    await launch(event)
    await launch(event)
    const checkpoint = JSON.parse(store.getTask(task.id).checkpoint_json)
    assert.deepEqual(checkpoint.completed, completed)
    assert.equal(store.getRun(checkpoint.pending).line_id, 'replacement')
    assert.deepEqual(store.listRuns(task.id).map(run => run.agent), ['claude','pi','pi'])
    assert.equal(store.getInbox(event.id).state, 'archived')
  } finally { await dag.close() }
})

test('resubmitted implementation failures preserve routing and reject a concurrent retry', async t => {
  const { store, task, create, fail, retry } = retryFixture(t)
  const run = create('implementation', 'implement', { nodeId: 'builder', agent: 'claude', model: 'builder-large' })
  const event = fail(run)
  let resume
  const waiting = new Promise(resolve => { resume = resolve })
  const launch = retry({ board: { dispatchTask: async (card, override) => {
    assert.equal(card.line_id, run.line_id)
    assert.deepEqual(override.options, { nodeId: 'builder', agent: 'claude', model: 'builder-large' })
    await waiting
    create('replacement', 'implement')
  } } })
  const ongoing = launch(event)
  await assert.rejects(launch(event), { status: 409 })
  resume()
  await ongoing
  store.changeInbox(event.id, 'restore')
  await assert.rejects(launch(event), { status: 409 })
  assert.equal(store.getTask(task.id).line_id, 'replacement')
  assert.equal(store.getInbox(event.id).state, 'inbox')
})
