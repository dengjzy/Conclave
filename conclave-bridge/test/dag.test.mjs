import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDag, taskGraph } from '../src/dag.mjs'
import { openStore } from '../src/store.mjs'

test('stage order and explicit edges share cycle detection', () => {
  const nodes = [{ id: 'plan', stage: 1 }, { id: 'a', stage: 2 }, { id: 'b', stage: 2 }, { id: 'merge', stage: 3 }]
  const g = taskGraph(nodes, [])
  assert.deepEqual([...g.upstream.get('merge')], ['a','b'])
  assert.throws(() => taskGraph(nodes, [{ from_id: 'merge', to_id: 'a' }]), { status: 400 })
  assert.throws(() => taskGraph(nodes, [{ from_id: 'a', to_id: 'a' }]), { status: 400 })
  assert.throws(() => taskGraph(nodes, [{ from_id: 'a', to_id: 'other' }]), { status: 400 })
})

test('1+2+1 dispatch respects the gate, concurrency and the unaffected sibling across rework', async (t) => {
  const store = openStore()
  t.after(() => store.close())
  const parent = store.createTask({ projectDir: '/test', title: 'Delivery' })
  const nodes = ['Plan', 'A', 'B', 'Merge'].map((title, i) => {
    const task = store.createTask({ projectDir: '/test', title, status: 'todo', gateMode: i === 3 ? 'manual' : 'auto' })
    return store.updateDagTask(task.id, { parent_id: parent.id, stage: [0,1,1,2][i] })
  })
  const [plan,a,b,merge] = nodes
  const briefs = []
  const board = { async dispatchTask(task, { options, prompt, externalId }) {
    assert.equal(options.useWorktree, true)
    briefs.push(prompt)
    return store.createRun({ taskId: task.id, lineId: externalId })
  } }
  const core = { request: async (method,{ id }) => ({ indexPath: id + '.md', outputsDir: 'outputs/' + id, content: 'Summary' }) }
  const dag = createDag({ store, core, board, maxConcurrentNodes: 2, onError: assert.fail })
  const count = (node) => store.listRuns(node.id).length
  const done = node => store.updateDagTask(node.id, { status: 'done' })
  await dag.schedule()
  assert.deepEqual(nodes.map(count), [1,0,0,0])
  done(plan)
  await dag.schedule()
  assert.deepEqual(nodes.map(count), [1,1,1,0])
  assert.ok(briefs[1].includes('Outputs: outputs/'))
  assert.throws(() => dag.release(merge), { status: 409 })
  done(a); done(b)
  await dag.schedule()
  assert.equal(store.listInbox().filter(event => event.kind === 'unblocked').length, 1)
  dag.release(merge)
  await dag.schedule()
  assert.deepEqual(nodes.map(count), [1,1,1,1])
  done(merge)
  const affected = dag.rework(merge, { targetId: a.id, note: 'Fix A only' })
  assert.deepEqual(affected, [a.id,merge.id])
  await dag.schedule()
  assert.equal(count(b), 1)
  assert.equal(store.getTask(b.id).status, 'done')
  done(a)
  await dag.schedule()
  dag.release(store.getTask(merge.id))
  await dag.schedule()
  assert.deepEqual(nodes.map(count), [1,2,1,2])
  await dag.close()
})

test('a one-slot limit serializes two eligible nodes and template edits are saved', async (t) => {
  const store = openStore()
  t.after(() => store.close())
  const parent = store.createTask({ title: 'Parent', projectDir: '/dir' })
  for (const title of ['a','b']) {
    const task = store.createTask({ title, projectDir: '/dir', gateMode: 'auto', status: 'todo' })
    store.updateDagTask(task.id, { parent_id: parent.id })
  }
  const launches = []
  const board = { async dispatchTask(task) { launches.push(task.id); store.createRun({ taskId: task.id, lineId: task.id }) } }
  const dag = createDag({ store, board, maxConcurrentNodes: 1 })
  await dag.schedule()
  await dag.schedule()
  assert.equal(launches.length, 1)
  store.updateDagTask(launches[0], { status: 'done' })
  await dag.schedule()
  assert.equal(launches.length, 2)
  const templates = store.listTemplates()
  assert.equal(templates.length,3)
  const { id, definition_json } = templates[0]
  store.saveTemplate('Edited', JSON.parse(definition_json), id)
  assert.equal(store.getTemplate(id).name, 'Edited')
  await dag.close()
})
