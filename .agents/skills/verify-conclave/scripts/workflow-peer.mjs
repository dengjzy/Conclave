import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'

const evidence = process.argv[2] ?? (await mkdtemp(path.join(tmpdir(), 'conclave-peer-evidence-')))
const dir = path.dirname(fileURLToPath(import.meta.url))
const sandboxFile = path.join(evidence, 'sandbox.json')
const sandbox = (...args) => promisify(execFile)(process.execPath, [path.join(dir, 'sandbox.mjs'), ...args])
await sandbox('start', '--out', evidence, '--fake-agents')
let rpc
try {
  const state = JSON.parse(await readFile(sandboxFile, 'utf8'))
  await sandbox('doctor', '--sandbox', sandboxFile)
  const shim = path.join(state.scratchDir, 'bin', 'claude')
  await copyFile(path.join(dir, 'fixtures', 'peer-agent.mjs'), shim)
  await chmod(shim, 0o755)
  rpc = await connectRpc(state.wsUrl)
  const [space] = await rpc.call('workbenchesV2.list', {})
  assert.ok(space)
  const workflow = await rpc.call('workflows.save', {
    id: 'peer-check',
    spaceId: space.id,
    name: 'peer check',
    peerPolicy: { enabled: true },
    steps: [
      {
        key: 'work',
        title: 'Build and test',
        kind: 'parallel',
        lanes: ['dev', 'tester'].map((key) => ({ key, title: key, agent: { agent: 'claude' } }))
      }
    ]
  })
  const { id } = await rpc.call('runs.start', { spaceId: space.id, workflowId: workflow.id, requestId: randomUUID() })
  const end = Date.now() + 90_000
  let run
  let steps
  do {
    run = await rpc.call('runs.get', { id })
    steps = await rpc.call('runs.steps', { runId: id })
    if (['succeeded', 'failed', 'cancelled', 'waiting_verification'].includes(run.status)) break
    await delay(100)
  } while (Date.now() < end)
  const artifacts = await rpc.call('artifacts.list', { spaceId: space.id, runId: id })
  await writeFile(path.join(evidence, 'peer-run.json'), JSON.stringify({ run, steps, artifacts }, null, 2))
  assert.equal(run.status, 'succeeded', JSON.stringify(steps))
  assert.equal(run.hopsUsed, 3)
  assert.deepEqual(artifacts.map((a) => [a.outputName, a.revision]).sort(), [
    ['image', 1],
    ['image', 2],
    ['log', 1]
  ])
  assert.ok(artifacts.every((a) => a.digest && a.stepRunId))
} finally {
  rpc?.close()
  await sandbox('stop', '--sandbox', sandboxFile)
}
const snapshot = JSON.parse(await readFile(path.join(evidence, 'db-and-git-snapshot.json'), 'utf8'))
const messages = snapshot.database.tables.peer_messages.rows
assert.equal(messages.length, 3)
assert.ok(messages.every((message) => message.status === 'delivered' && message.delivered_stage_id))
assert.equal(messages[0].delivered_stage_id, messages[2].delivered_stage_id)
console.log('workflow-peer: ok · 3 delivered hops · 2 image revisions · ' + evidence)
