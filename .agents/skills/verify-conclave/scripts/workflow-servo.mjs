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

const evidence = process.argv[2] ?? (await mkdtemp(path.join(tmpdir(), 'conclave-servo-')))
const dir = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(dir, 'fixtures', 'servo-agent.mjs')
const sandbox = (...args) => promisify(execFile)(process.execPath, [path.join(dir, 'sandbox.mjs'), ...args])
const sandboxFile = path.join(evidence, 'sandbox.json')

async function readResult(file) {
  const end = Date.now() + 30_000
  while (Date.now() < end) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await delay(80)
  }
  throw new Error('Timed out awaiting ' + file)
}

await sandbox('start', '--out', evidence, '--fake-agents')
let rpc
try {
  const state = JSON.parse(await readFile(sandboxFile, 'utf8'))
  await sandbox('doctor', '--sandbox', sandboxFile)
  const shim = path.join(state.scratchDir, 'bin', 'claude')
  await copyFile(fixture, shim)
  await chmod(shim, 0o755)
  const sample = JSON.parse(
    await readFile(new URL('../../../../templates/nodes/servo-gui.json', import.meta.url), 'utf8')
  )
  const service = sample.mcpServices[0]
  rpc = await connectRpc(state.wsUrl)
  await rpc.call('nodes.save', {
    ...sample,
    transport: { kind: 'local' },
    mcpServices: [{ ...service, stdioCommand: [process.execPath, fixture, '--servo-test-service'] }]
  })
  const [space] = await rpc.call('workbenchesV2.list', {})
  const workflow = await rpc.call('workflows.save', {
    id: 'servo-check',
    spaceId: space.id,
    name: 'Servo rules',
    steps: [
      {
        key: 'inspect',
        kind: 'agent',
        title: 'Inspect',
        agent: { agent: 'claude', permissionMode: 'readOnly', mcpNodeIds: [sample.id] }
      }
    ]
  })
  const run = await rpc.call('runs.start', { workflowId: workflow.id, spaceId: space.id, requestId: randomUUID() })
  const first = await readResult(path.join(state.home, 'servo-first.json'))
  assert.deepEqual(first.list.result.tools, [{ name: 'uart_read' }])
  assert.deepEqual(first.allowed.result, { called: 'uart_read' })
  assert.equal(first.forbidden.error.code, -32602)
  const [step] = await rpc.call('runs.steps', { runId: run.id })
  assert.deepEqual(step.leaseNodeIds, [sample.id])
  const paused = await rpc.call('runs.setHumanPending', { stepRunId: step.id, pending: true })
  assert.equal(paused.status, 'waiting_human')
  await writeFile(path.join(state.home, 'servo-paused'), '')
  const revoked = await readResult(path.join(state.home, 'servo-revoked.json'))
  assert.equal(revoked.error.message, 'workflow-mcp-inactive')
  const calls = (await readFile(path.join(state.home, 'servo-actual-calls'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.deepEqual(calls, [{ name: 'uart_read', arguments: {} }])
  await writeFile(path.join(evidence, 'servo-results.json'), JSON.stringify({ ...first, revoked, calls }, null, 2))
  console.log(
    'workflow-servo: ok · filtered tool list · one allowed UART call · logging and suspended calls denied · ' + evidence
  )
} finally {
  rpc?.close()
  await sandbox('stop', '--sandbox', sandboxFile)
}
