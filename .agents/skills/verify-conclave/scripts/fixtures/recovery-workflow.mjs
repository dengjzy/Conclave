import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node } from '../../../../../packages/protocol/src/index.ts'
import { applyLegacyMigrations } from '../../../../../packages/core/src/legacy-database.ts'
import { MIGRATIONS } from '../../../../../packages/core/src/task-store.ts'
import { MeshWorker, createMeshWorkerServer } from '../../../../../packages/core/src/mesh-worker.ts'

export async function seedHistory(folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(folder, 'conclave.db'))
  const chats = [randomUUID(), randomUUID()]
  const matter = randomUUID()
  try {
    applyLegacyMigrations(db, MIGRATIONS.slice(0, 71))
    db.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES (?,'Firmware','done',1,2)").run(matter)
    for (const id of chats)
      db.prepare(
        `INSERT INTO conversations(id,task_id,title,title_locked,agent,workspace_path,managed_workspace,created_at,updated_at)
      VALUES (?,?,'Past conversation',1,'claude',?,1,1,2)`
      ).run(id, matter, folder)
    db.prepare(
      `INSERT INTO capability_runs(id,task_id,request_id,action_id,node_id,node_label,audio_hash,status,segments,created_at,reviewed_at)
      VALUES (?,?,'review','transcribe','local','Local','old','succeeded',?,1,2)`
    ).run(randomUUID(), matter, JSON.stringify([{ startMs: 0, endMs: 15, text: 'approved' }]))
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
  return { matter, chats, token }
}

export async function readHistory(rpc, { matter, chats }) {
  const { spaceId } = await rpc.call('matters.get', { id: matter })
  const runs = await rpc.call('runs.list', { spaceId, matterId: matter })
  const imported = runs.filter((run) => run.requestId.startsWith('history:'))
  const steps = (await Promise.all(imported.map((run) => rpc.call('runs.steps', { runId: run.id })))).flat()
  assert.deepEqual(steps.flatMap((s) => (s.conversationId ? [s.conversationId] : [])).sort(), [...chats].sort())
  const artifacts = (
    await Promise.all(steps.map((s) => rpc.call('artifacts.list', { spaceId, stepRunId: s.id })))
  ).flat()
  assert.equal(artifacts.length, 3)
  assert.equal(artifacts.find((a) => a.kind === 'transcript').metadata.segments[0].text, 'approved')
  return artifacts.map((a) => a.id).sort()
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
