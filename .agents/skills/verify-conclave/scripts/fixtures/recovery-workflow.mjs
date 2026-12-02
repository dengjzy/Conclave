import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node } from '../../../../../packages/protocol/src/index.ts'
import { applyLegacyMigrations } from '../../../../../packages/core/src/legacy-database.ts'
import { MIGRATIONS, migrateCoreDatabase } from '../../../../../packages/core/src/core-database.ts'
import { MeshWorker, createMeshWorkerServer } from '../../../../../packages/core/src/mesh-worker.ts'

export async function seedHistory(folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(folder, 'conclave.db'))
  const chats = [randomUUID(), randomUUID(), randomUUID()]
  const matter = randomUUID()
  const added = randomUUID()
  const spaceId = 'delta-space'
  const reviewed = randomUUID()
  let tables
  try {
    applyLegacyMigrations(db, MIGRATIONS.slice(0, 71))
    db.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES (?,'Firmware','done',1,2)").run(matter)
    const saveChat = db.prepare(
        `INSERT INTO conversations(id,task_id,title,title_locked,agent,workspace_path,managed_workspace,created_at,updated_at)
      VALUES (?,?,'Past conversation',1,'claude',?,1,1,2)`
    )
    for (const id of chats.slice(0, 2)) saveChat.run(id, matter, folder)
    db.prepare(
      `INSERT INTO capability_runs(id,task_id,request_id,action_id,node_id,node_label,audio_hash,status,segments,created_at,reviewed_at)
      VALUES (?,?,'review','transcribe','local','Local','old','succeeded',?,1,2)`
    ).run(reviewed, matter, JSON.stringify([{ startMs: 0, endMs: 15, text: 'initial transcript' }]))
    migrateCoreDatabase(db, 72)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 72)
    assert.equal(db.prepare('SELECT count(*) AS n FROM artifacts').get().n, 3)
    // The v18 UI continued to write these tables after the first history import.
    db.prepare('INSERT INTO workbench_spaces(id,position,data,created_at,updated_at) VALUES (?,1,?,5,5)')
      .run(spaceId, JSON.stringify({ id: spaceId, name: 'Phase A edits', createdAt: 5, updatedAt: 5 }))
    db.prepare("INSERT INTO tasks(id,title,status,space_id,created_at,updated_at) VALUES (?,'Post-import task','review',?,4,5)").run(added, spaceId)
    db.prepare("UPDATE tasks SET details='Edited after first import',updated_at=6 WHERE id=?").run(matter)
    db.prepare("UPDATE conversations SET title='Post-import conversation title',updated_at=7 WHERE id=?").run(chats[0])
    saveChat.run(chats[2], matter, folder)
    db.prepare('UPDATE capability_runs SET segments=?,reviewed_at=8 WHERE id=?')
      .run(JSON.stringify([{ startMs: 0, endMs: 20, text: 'approved' }]), reviewed)
    tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all().map(row => row.name)
  } finally {
    db.close()
  }
  const token = randomUUID()
  await writeFile(
    path.join(folder, 'credentials.json'),
    JSON.stringify({
      version: 1,
      records: {
        'node/fixture': { kind: 'bearer', payload: { token }, account: null, updatedAt: 1 }
      }
    }),
    { mode: 0o600 }
  )
  return { matter, chats, added, spaceId, reviewed, tables, token }
}

export async function readHistory(rpc, { matter, chats, added, spaceId: addedSpace, reviewed, tables }, home) {
  const { spaceId, body } = await rpc.call('matters.get', { id: matter })
  assert.equal(body, 'Edited after first import')
  const spaces = await rpc.call('workbenchesV2.list', {})
  assert.equal(spaces.find(space => space.id === addedSpace)?.name, 'Phase A edits')
  const created = await rpc.call('matters.get', { id: added })
  assert.deepEqual([created.spaceId, created.title, created.stage], [addedSpace, 'Post-import task', 'review'])
  const runs = await rpc.call('runs.list', { spaceId, matterId: matter })
  const imported = runs.filter((run) => run.requestId.startsWith('history:'))
  const steps = (await Promise.all(imported.map((run) => rpc.call('runs.steps', { runId: run.id })))).flat()
  assert.deepEqual(steps.flatMap((s) => (s.conversationId ? [s.conversationId] : [])).sort(), [...chats].sort())
  const artifacts = (
    await Promise.all(steps.map((s) => rpc.call('artifacts.list', { spaceId, stepRunId: s.id })))
  ).flat()
  assert.equal(artifacts.length, 4)
  assert.equal(artifacts.find(a => a.metadata.conversationId === chats[0]).title, 'Post-import conversation title')
  const transcript = artifacts.find(a => a.kind === 'transcript')
  assert.equal(transcript.metadata.segments[0].text, 'approved')
  assert.equal(transcript.metadata.reviewedAt, 8)
  const db = new DatabaseSync(path.join(home, 'conclave.db'), { readOnly: true })
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version
    const archived = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB '_legacy_*' ORDER BY name").all().map(row => row.name)
    assert.equal(version, 74)
    const retired = new Set(['tasks', 'task_repos', 'task_dependencies', 'task_contracts', 'flows', 'routines', 'capability_runs',
      'workbench_spaces', 'discussions', 'discussion_members', 'discussion_posts', 'bookmarks', 'ideas', 'squads',
      'squad_runs', 'squad_work', 'agent_profiles', 'agent_calls', 'todos'])
    assert.deepEqual(archived, tables.filter(name => retired.has(name)).map(name => '_legacy_' + name))
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'")
    for (const name of tables) assert.equal(Boolean(exists.get(name)), !retired.has(name), name)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare('SELECT details FROM _legacy_tasks WHERE id=?').get(matter).details, body)
    assert.equal(db.prepare('SELECT reviewed_at FROM _legacy_capability_runs WHERE id=?').get(reviewed).reviewed_at, 8)
    return { version, archived, matter, added, sourceTitle: created.title, body, artifacts: artifacts.map(a => a.id).sort() }
  } finally {
    db.close()
  }
}

export async function delayedWorker(folder, token) {
  const script = fileURLToPath(new URL('./recovery-capability.mjs', import.meta.url))
  const argv = (op) => [process.execPath, script, op, folder]
  const db = new DatabaseSync(path.join(folder, 'worker.db'))
  const worker = new MeshWorker(
    db,
    folder,
    Node.parse({
      id: 'fixture',
      label: 'Fixture',
      transport: { kind: 'local' },
      capabilities: [{ id: 'flash', title: 'Flash', command: argv('flash') }]
    })
  )
  const http = createMeshWorkerServer(worker, token)
  let dropped
  http.prependListener('request', (req, res) => {
    if (req.method === 'PUT' && req.url.startsWith('/runs/') && !dropped) {
      dropped = req.url.slice('/runs/'.length)
      // Keep the real PUT response in flight until the core that issued it is killed.
      res.end = () => res
    }
  })
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  const info = http.address()
  const firmware = { name: 'fw', fromStep: 'build', outputName: 'fw_image' }
  return {
    async start(rpc, matterId, until) {
      await rpc.call('nodes.save', {
        id: 'board',
        label: 'Test board',
        leaseMode: 'exclusive',
        maxConcurrency: 1,
        transport: { kind: 'http', url: 'http://127.0.0.1:' + info.port, credentialKey: 'fixture' },
        capabilities: [{ id: 'flash', title: 'Flash', idempotentByCallerRunId: true }]
      })
      await rpc.call('workflows.save', {
        id: 'check-board',
        name: 'Check board',
        steps: [
          { key: 'build', kind: 'exec', title: 'Build', exec: { command: argv('build') } },
          {
            key: 'approve',
            kind: 'gate',
            title: 'Approve',
            gate: { prompt: 'Use this firmware?', pinInputs: [firmware] }
          },
          {
            key: 'flash',
            kind: 'exec',
            title: 'Test board',
            exec: {
              nodeId: 'board',
              capabilityId: 'flash',
              requiresGates: ['approve'],
              inputs: [firmware],
              params: { image: '{{inputs.fw.uriOrPath}}' }
            }
          },
          {
            key: 'report',
            kind: 'exec',
            title: 'Report',
            exec: {
              command: argv('report'),
              inputs: [{ name: 'log', fromStep: 'flash', outputName: 'test_log' }],
              params: { log: '{{inputs.log.uriOrPath}}' }
            }
          }
        ]
      })
      const submit = async () => {
        const run = await rpc.call('runs.start', {
          workflowId: 'check-board',
          spaceId: 'default',
          matterId,
          requestId: randomUUID()
        })
        const [gate] = (await rpc.call('runs.steps', { runId: run.id })).filter((s) => s.stepKey === 'approve')
        await until(
          async () => (await rpc.call('runs.get', { id: run.id })).status === 'waiting_human',
          'firmware approval'
        )
        await rpc.call('runs.approve', { stepRunId: gate.id })
        return run.id
      }
      const first = await submit()
      await until(() => dropped && worker.receipt(dropped)?.status === 'running', 'durable worker acceptance')
      const second = await submit()
      await until(
        async () => (await rpc.call('runs.get', { id: second })).status === 'waiting_node',
        'second run waiting on board'
      )
      return [first, second]
    },
    async finish(rpc, runs, until) {
      const [first, second] = runs
      const getStep = async (id, key) => (await rpc.call('runs.steps', { runId: id })).find((s) => s.stepKey === key)
      assert.equal((await getStep(first, 'flash')).externalRunId, dropped)
      assert.equal((await getStep(second, 'flash')).status, 'waiting_node')
      await writeFile(path.join(folder, 'release-board'), '')
      for (const id of runs)
        await until(async () => (await rpc.call('runs.get', { id })).status === 'succeeded', 'recovered workflow ' + id)
      for (const runId of runs) {
        const records = await rpc.call('artifacts.list', { spaceId: 'default', runId })
        assert.deepEqual(records.map((a) => [a.outputName, a.revision]).sort(), [
          ['fw_image', 1],
          ['test_log', 1]
        ])
      }
      const flashes = (await readFile(path.join(folder, 'flashes'), 'utf8')).trim().split('\n')
      assert.equal(flashes.length, 2)
      assert.equal(flashes.filter((file) => file.includes(dropped)).length, 1)
      assert.equal(await readFile(path.join(folder, 'final-report'), 'utf8'), 'firmware verified')
      return { first, second, externalRunId: dropped, flashes }
    },
    async close() {
      await writeFile(path.join(folder, 'release-board'), '')
      http.closeAllConnections()
      await new Promise((resolve) => http.close(resolve))
      db.close()
    }
  }
}
