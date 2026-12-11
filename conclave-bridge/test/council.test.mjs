import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDag } from '../src/dag.mjs'
import { councilConfig, readCheckpoint } from '../src/council.mjs'
import { openStore } from '../src/store.mjs'

test('Council persists each speaker across a restart, retries the failed member and stops at consensus', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'council-checkpoint-'))
  const file = join(root, 'state.sqlite')
  let store = openStore(file)
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }) })
  const projectDir = root
  const parent = store.createTask({ title: 'Parent', projectDir })
  const task = store.createTask({ title: 'Debate', projectDir, status: 'todo', gateMode: 'auto' })
  const config = councilConfig({ mode: 'debate', rounds: 3, members: [{ agent: 'claude' }, { agent: 'pi', nodeId: 'remote' }] })
  store.updateDagTask(task.id, { parent_id: parent.id, council_config_json: JSON.stringify(config) })
  const launches = []
  let answer
  const core = { request: async () => [{ role: 'assistant', complete: true, text: answer }] }
  const board = { async createLine(task,{ options, externalId, role, prompt }) {
    launches.push({ options, prompt })
    return { run: store.createRun({ taskId: task.id, lineId: externalId, role, ...options }) }
  } }
  let dag = createDag({ store, core, board })
  async function finish(text, error) {
    answer = text
    const run = store.listRuns(task.id).at(-1)
    store.settleRun(run.id, { turnKey: '1', error })
    await dag.schedule()
  }
  await dag.schedule()
  await finish('Design proposal')
  assert.deepEqual(launches.map(item => item.options.agent), ['claude','pi'])
  assert.match(launches[1].prompt, /Design proposal/)
  assert.equal(launches[1].options.nodeId, 'remote')
  await finish('', 'Provider stopped')
  assert.equal(store.getTask(task.id).status,'blocked')
  await dag.close()
  store.close()
  store = openStore(file)
  dag = createDag({ store, core, board })
  dag.release(store.getTask(task.id))
  await dag.schedule()
  assert.deepEqual(launches.map(item => item.options.agent), ['claude','pi','pi'])
  await finish('[CONSENSUS] Deliver this design')
  assert.equal(store.getTask(task.id).status,'in_review')
  assert.equal(readCheckpoint(store.getTask(task.id)).completed.length,2)
  assert.equal(launches.length,3)
  await dag.close()
})

test('relay has a single ordered round and debate bounds are validated', () => {
  assert.equal(councilConfig({ mode: 'relay', rounds: 3, members: [{ agent: 'claude' }] }).rounds, 1)
  assert.throws(() => councilConfig({ mode: 'debate', rounds: 4, members: [{ agent: 'pi' }] }), { status: 400 })
  assert.throws(() => councilConfig({ mode: 'relay', members: [] }), { status: 400 })
})
