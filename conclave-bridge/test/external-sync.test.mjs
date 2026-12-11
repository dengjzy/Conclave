import assert from 'node:assert/strict'
import test from 'node:test'
import { startExternalSync } from '../src/external-sync.mjs'
import { openStore } from '../src/store.mjs'

test('project tracking imports only new sessions from this node and directory and deduplicates overlap/restarts', async () => {
  const store = openStore()
  const project = store.createProject({ name: 'remote', projectDir: '/work', nodeId: 'paired' })
  const calls = []
  const sample = {
    cwd: '/work',
    agent: 'claude',
    sessionId: 'new',
    startedAt: 25,
    title: 'Title',
    firstPrompt: 'Describe',
    problem: null,
  }
  const core = {
    request: async (method, params) => {
      calls.push([method, params])
      if (method === 'sessionImports.list')
        return {
          sessions: [
            { ...sample, startedAt: 1 },
            { ...sample, cwd: '/work-alike' },
            { ...sample, problem: 'missing-cwd' },
            sample,
          ],
        }
      if (method === 'sessionImports.import') return { conversations: [{ id: 'paired-line' }] }
      assert.fail(method)
    },
    refresh: async (id) => {
      assert.equal(id, 'paired-line')
    },
  }
  const board = { createTask: (input) => store.createTask({ ...input, projectDir: '/work', nodeId: 'paired' }) }
  let sync = startExternalSync({ store, board, core })
  try {
    assert.equal(await sync.poll(project.id), 0)
    assert.equal(calls.length, 0)
    store.setExternalSync(project.id, true, 10)
    await Promise.all([sync.poll(project.id), sync.poll(project.id)])
    const [task] = store.listTasks()
    assert.equal(task.external_id, 'external:paired:claude:new')
    assert.equal(task.line_id, 'paired-line')
    assert.equal(task.project_id, project.id)
    assert.equal(store.listInbox()[0].kind, 'external_imported')
    await sync.close()
    sync = startExternalSync({ store, board, core })
    await sync.poll(project.id)
    assert.equal(store.listTasks().length, 1)
    assert.equal(store.listRuns(task.id).length, 1)
    assert.deepEqual(
      calls.filter(([method]) => method === 'sessionImports.import'),
      [['sessionImports.import', { nodeId: 'paired', sessions: [{ agent: 'claude', sessionId: 'new' }] }]],
    )
  } finally {
    await sync.close()
    store.close()
  }
})
