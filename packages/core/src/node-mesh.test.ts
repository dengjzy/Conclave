import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Artifact, Node, WorkerIdentity, WorkflowDefinition } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { NodeMesh, idleProbeMatches } from './node-mesh'
import { createMeshWorkerServer, MeshWorker } from './mesh-worker'
import { sha256, nodeAgentCommand, nodeCommand } from './node-transport'

let home: string
let db: DatabaseSync
let mesh: NodeMesh
let workerDb: DatabaseSync
let server: ReturnType<typeof createMeshWorkerServer> | undefined

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'conclave-node-mesh-'))
  db = new DatabaseSync(path.join(home, 'core.sqlite'))
  new CoreDatabase(db)
  mesh = new NodeMesh(db, home, { credential: (key) => (key === 'rig' ? 'test-token' : undefined) })
  workerDb = new DatabaseSync(path.join(home, 'worker.sqlite'))
})
afterEach(async () => {
  if (server) {
    server.closeAllConnections()
    await new Promise<void>((r) => server?.close(() => r()))
    server = undefined
  }
  db.close()
  workerDb.close()
  await rm(home, { recursive: true, force: true })
})

const capability = { id: 'rig.test', title: 'Test operation', idempotentByCallerRunId: true }
const busyUntilReleased = `
  const fs = require('node:fs')
  process.stdin.once('data', data => {
    const {counter, release} = JSON.parse(data)
    fs.appendFileSync(counter,'start\\n')
    const poll = setInterval(() => { if (fs.existsSync(release)) clearInterval(poll) },10)
  })
`

async function workerFixture() {
  const config = Node.parse({
    id: 'rig',
    label: 'Rig',
    transport: { kind: 'local' },
    sharedMountRoot: home,
    idleProbe: {
      command: [
        process.execPath,
        '-e',
        "process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",
        path.join(home, 'idle.json')
      ],
      requiredEquals: { idle: true }
    },
    capabilities: [{ ...capability, command: [process.execPath, '-e', busyUntilReleased] }]
  })
  const worker = new MeshWorker(workerDb, home, config)
  server = createMeshWorkerServer(worker, 'test-token')
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no-worker-address')
  const url = 'http://127.0.0.1:' + address.port
  const node = mesh.save(
    Node.parse({
      id: 'rig',
      label: 'Rig',
      transport: { kind: 'http', url, credentialKey: 'rig' },
      capabilities: [capability],
      leaseMode: 'exclusive',
      sharedMountRoot: home,
      idleProbe: { httpPath: '/idle-probe', requiredEquals: { idle: true, dutBusy: false, spiHeld: false } }
    })
  )
  const auth = { Authorization: 'Bearer test-token' }
  const identity = WorkerIdentity.parse(await (await fetch(url + '/health', { headers: auth })).json())
  const headers = { ...auth, 'X-Conclave-Worker-Instance': identity.workerInstanceId }
  const params = { counter: path.join(home, 'count'), release: path.join(home, 'release') }
  const input = { capabilityId: capability.id, params, digest: {} }
  const call = (method: string, endpoint: string, body?: object) =>
    fetch(url + endpoint, { method, headers, body: body && JSON.stringify(body) })
  return { node, url, identity, headers, input, params, worker, call }
}

function newStep(nodeId: string) {
  const runId = randomUUID(),
    stepId = randomUUID()
  const workflow = WorkflowDefinition.parse({
    id: 'mesh',
    name: 'mesh',
    steps: [{ key: 'board', kind: 'exec', title: 'Board', exec: { nodeId, capabilityId: capability.id } }]
  })
  db.prepare(
    `INSERT INTO work_runs(id,space_id,workflow_id,request_id,status,data_json,created_at,updated_at) VALUES(?,'lab','mesh',?,'running',?,0,0)`
  ).run(runId, randomUUID(), JSON.stringify({ workflowSnapshot: workflow }))
  db.prepare(
    `INSERT INTO step_runs(id,run_id,space_id,step_key,attempt,status,host_node_id,lease_node_ids_json,started_at)
    VALUES(?,?,'lab','board',1,'running',?,?,1)`
  ).run(stepId, runId, nodeId, JSON.stringify([nodeId]))
  return { runId, stepId }
}

describe('mesh execution worker', () => {
  it('keeps the operation result when a capability reports failure on stdout', async () => {
    const node = Node.parse({
      id: 'rig',
      label: 'Rig',
      transport: { kind: 'local' },
      capabilities: [
        {
          ...capability,
          command: [process.execPath, '-e', 'console.log(JSON.stringify({status:"failed",error:"board-busy"}))']
        }
      ]
    })
    const worker = new MeshWorker(workerDb, home, node)
    const id = randomUUID()
    const input = { capabilityId: capability.id, params: {}, digest: {}, verifiedInputs: [] }
    await worker.submit(id, input)
    await expect.poll(() => worker.receipt(id)).toMatchObject({ status: 'failed', error: 'board-busy' })
    expect(await worker.submit(id, input)).toMatchObject({ status: 'failed', error: 'board-busy' })
  })

  it('arbitrates a delayed PUT against close, persists the fence and rejects a replacement worker identity', async () => {
    const { url, headers, call, input, worker, identity } = await workerFixture()
    const endpoint = '/runs/' + randomUUID(),
      body = JSON.stringify(input)
    const pending = request(url + endpoint, {
      method: 'PUT',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) }
    })
    const answer = new Promise<number | undefined>((resolve, reject) => {
      pending.once('response', (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      pending.once('error', reject)
    })
    pending.write(body.slice(0, 8))
    expect(await (await call('POST', endpoint + '/close')).json()).toMatchObject({
      closed: true,
      outcome: 'tombstoned'
    })
    expect(await (await call('POST', endpoint + '/close')).json()).toMatchObject({
      closed: true,
      outcome: 'already_tombstoned'
    })
    pending.end(body.slice(8))
    expect(await answer).toBe(409)
    expect(await (await call('PUT', endpoint, input)).json()).toMatchObject({ error: 'run-closed' })
    expect(
      await (
        await fetch(url + endpoint, { headers: { ...headers, 'X-Conclave-Worker-Instance': randomUUID() } })
      ).json()
    ).toMatchObject({ error: 'worker-instance-mismatch' })
    const reopened = new MeshWorker(
      workerDb,
      home,
      Node.parse({ id: 'rig', label: 'Rig', transport: { kind: 'local' } })
    )
    expect(reopened.workerInstanceId).toBe(identity.workerInstanceId)
    expect(reopened.close(endpoint.slice(6))).toMatchObject({ closed: true, outcome: 'already_tombstoned' })
    expect(worker.receipt(endpoint.slice(6))).toBeNull()
  })

  it('recovers absent jobs only after a same-instance fence and quarantines a replacement database', async () => {
    const { node, worker, identity } = await workerFixture()
    const a = newStep(node.id),
      b = newStep(node.id)
    const missing = randomUUID()
    expect(mesh.acquire(a.runId, a.stepId)).toBe(true)
    db.prepare('UPDATE step_runs SET external_run_id=?,worker_instance_id=? WHERE id=?').run(
      missing,
      identity.workerInstanceId,
      a.stepId
    )
    expect(await mesh.recover(a.stepId)).toMatchObject({ status: 'failed', error: 'run-closed' })
    expect(worker.close(missing)).toMatchObject({ outcome: 'already_tombstoned' })
    db.prepare('UPDATE step_runs SET external_run_id=?,worker_instance_id=? WHERE id=?').run(
      randomUUID(),
      randomUUID(),
      a.stepId
    )
    expect(await mesh.recover(a.stepId)).toMatchObject({ status: 'waiting_verification' })
    expect(mesh.leases(node.id)[0]?.status).toBe('unverified')
    expect(mesh.acquire(b.runId, b.stepId)).toBe(false)
    expect(db.prepare('SELECT status,node_verification_pending FROM step_runs WHERE id=?').get(a.stepId)).toMatchObject(
      {
        status: 'waiting_verification',
        node_verification_pending: 1
      }
    )
  })

  it('holds a running operation across a lost reply, never repeats its side effect and requires full idle evidence', async () => {
    const { node, params, call, input } = await workerFixture()
    const a = newStep(node.id),
      b = newStep(node.id)
    expect(mesh.acquire(a.runId, a.stepId)).toBe(true)
    expect(mesh.acquire(b.runId, b.stepId)).toBe(false)
    const submit = { nodeId: node.id, capabilityId: capability.id, params, inputDigests: {} }
    await mesh.execute(a.stepId, submit)
    const runChanged = vi.fn()
    const afterRestart = new NodeMesh(db, home, { credential: () => 'test-token', runChanged })
    const id = db.prepare('SELECT external_run_id FROM step_runs WHERE id=?').get(a.stepId)?.external_run_id
    expect(typeof id).toBe('string')
    expect(await (await call('PUT', '/runs/' + id, input)).json()).toMatchObject({ status: 'running' })
    await writeFile(path.join(home, 'idle.json'), JSON.stringify({ idle: true, dutBusy: false, spiHeld: false }))
    expect(await afterRestart.close(a.stepId)).toBe(false)
    expect((await afterRestart.recover(a.stepId)).status).toBe('running')
    expect(() => afterRestart.unverifyStep(randomUUID(), 'interrupted')).toThrow('step-run-not-found')
    expect(runChanged).not.toHaveBeenCalled()
    afterRestart.unverifyStep(a.stepId, 'interrupted')
    afterRestart.unverifyStep(a.stepId, 'interrupted')
    expect(runChanged.mock.calls).toEqual([[a.runId]])
    const lease = afterRestart.leases(node.id)[0]!
    expect(() => mesh.delete(node.id)).toThrow('node-has-lease')
    expect(() => mesh.save({ ...node, leaseMode: 'shared' })).toThrow('node-has-lease')
    expect(await afterRestart.verifyLease(lease.id)).toBe(false)
    await writeFile(path.join(home, 'idle.json'), JSON.stringify({ idle: true, dutBusy: false }))
    await writeFile(params.release, 'go')
    await expect.poll(async () => (await afterRestart.recover(a.stepId)).status).toBe('succeeded')
    expect(await afterRestart.verifyLease(lease.id)).toBe(false)
    expect(afterRestart.acquire(b.runId, b.stepId)).toBe(false)
    await writeFile(path.join(home, 'idle.json'), JSON.stringify({ idle: true, dutBusy: false, spiHeld: false }))
    expect(await afterRestart.verifyLease(lease.id)).toBe(true)
    expect(runChanged.mock.calls).toEqual([[a.runId], [a.runId]])
    expect(afterRestart.leases(node.id)[0]?.verifyNote).toBe('external-job-closed-and-node-idle')
    expect(afterRestart.acquire(b.runId, b.stepId)).toBe(true)
    expect(await readFile(params.counter, 'utf8')).toBe('start\n')
  })
})

it('requires a recorded terminal local result and a positive probe to release a non-idempotent operation', async () => {
  const node = mesh.save(
    Node.parse({
      id: 'local-rig',
      label: 'Rig',
      transport: { kind: 'local' },
      leaseMode: 'exclusive',
      idleProbe: {
        command: [process.execPath, '-e', 'console.log(JSON.stringify({idle:true}))'],
        requiredEquals: { idle: true }
      }
    })
  )
  const a = newStep(node.id),
    b = newStep(node.id)
  expect(mesh.acquire(a.runId, a.stepId)).toBe(true)
  mesh.unverifyStep(a.stepId, 'local-receipt-outstanding')
  const lease = mesh.leases(node.id)[0]!
  expect(await mesh.verifyLease(lease.id)).toBe(false)
  expect(mesh.acquire(b.runId, b.stepId)).toBe(false)
  db.prepare('UPDATE work_runs SET data_json=json_set(data_json,?,json(?)) WHERE id=?').run(
    '$.receipts.' + a.stepId,
    JSON.stringify({ status: 'succeeded', outputs: [] }),
    a.runId
  )
  expect(await mesh.verifyLease(lease.id)).toBe(true)
  expect(mesh.acquire(b.runId, b.stepId)).toBe(true)
})

it('renews the lease of a live process across multiple TTLs without reviving a quarantined lease', async () => {
  const node = mesh.save(
    Node.parse({
      id: 'local-rig',
      label: 'Rig',
      transport: { kind: 'local' },
      leaseMode: 'exclusive',
      capabilities: [{ ...capability, command: [process.execPath, '-e', busyUntilReleased] }]
    })
  )
  const a = newStep(node.id),
    b = newStep(node.id)
  const params = { counter: path.join(home, 'counter'), release: path.join(home, 'release') }
  expect(mesh.acquire(a.runId, a.stepId)).toBe(true)
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  const processResult = mesh.execute(a.stepId, {
    nodeId: node.id,
    capabilityId: capability.id,
    params,
    inputDigests: {}
  })
  try {
    vi.advanceTimersByTime(300_000)
    mesh.expire()
    expect(mesh.leases(node.id)[0]).toMatchObject({ status: 'active', heartbeatAt: Date.now() })
    expect(mesh.acquire(b.runId, b.stepId)).toBe(false)
    mesh.unverifyStep(a.stepId, 'lost-job')
    const last = mesh.leases(node.id)[0]?.heartbeatAt
    vi.advanceTimersByTime(150_000)
    expect(mesh.leases(node.id)[0]).toMatchObject({ status: 'unverified', heartbeatAt: last })
    expect(mesh.acquire(b.runId, b.stepId)).toBe(false)
  } finally {
    await writeFile(params.release, 'go')
    try {
      await processResult
    } finally {
      vi.useRealTimers()
    }
  }
})

it('rechecks every idle probe field including types, missing fields and empty declarations', () => {
  const fields = { idle: true, dutBusy: false, spiHeld: false }
  expect(idleProbeMatches(fields, { ...fields, other: 0 })).toBe(true)
  for (const body of [{ idle: true, dutBusy: false }, { ...fields, spiHeld: 'false' }, { ...fields, dutBusy: 0 }, null])
    expect(idleProbeMatches(fields, body)).toBe(false)
  expect(idleProbeMatches({}, {})).toBe(false)
})

it('takes digest-verified immutable copies across HTTP and shared paths, rejecting changed mutable sources', async () => {
  const { node } = await workerFixture()
  const source = path.join(home, 'image.bin')
  const bytes = Buffer.from([0, 1, 2, 255]),
    digest = sha256(bytes)
  const local = mesh.get('local')
  mesh.save({ ...local, sharedMountRoot: home })
  await writeFile(source, bytes)
  const artifact = Artifact.parse({
    id: randomUUID(),
    spaceId: 'lab',
    runId: randomUUID(),
    kind: 'file',
    title: 'image',
    uriOrPath: source,
    digest,
    createdAt: 0
  })
  const remote = await mesh.stage(artifact, node.id)
  expect(remote).not.toBe(source)
  await writeFile(source, 'changed')
  expect(await readFile(remote)).toEqual(bytes)
  await expect(mesh.stage(artifact, node.id)).rejects.toThrow('artifact-digest-mismatch')
  const localCopy = await mesh.stage({ ...artifact, nodeId: node.id, uriOrPath: remote }, 'local')
  expect(await readFile(localCopy)).toEqual(bytes)
  mesh.save({ ...local, sharedMountRoot: null })
  const downloaded = await mesh.stage({ ...artifact, nodeId: node.id, uriOrPath: remote }, 'local')
  expect(await readFile(downloaded)).toEqual(bytes)
})

it('quotes SSH remote arguments and separately delimits the login destination', () => {
  const n = Node.parse({
    id: 'ssh',
    label: 'SSH',
    transport: { kind: 'ssh', host: 'builder', port: 2200, user: 'user' }
  })
  const cmd = nodeCommand(n, ['tool', "a'b", 'x y'], '/work tree')
  expect(cmd.command).toBe('ssh')
  expect(cmd.args.slice(-3)).toEqual(['--', 'user@builder', "cd '/work tree' && exec 'tool' 'a'\\''b' 'x y'"])
})

it('sends SSH agent commands as an argv payload to a fixed launcher', () => {
  const cwd = "/work tree/agent's"
  const n = Node.parse({ id: 'ssh', label: 'SSH', transport: { kind: 'ssh', host: 'builder', defaultCwd: cwd } })
  const argv = ['agent', '--', 'multi\nline "prompt" with $HOME']
  const remote = nodeAgentCommand(n, argv).args.at(-1)!
  const other = nodeAgentCommand(n, ['other-agent'], '/elsewhere').args.at(-1)!
  const fixed = remote.slice(0, remote.lastIndexOf(' ') + 1)
  expect(other.slice(0, other.lastIndexOf(' ') + 1)).toBe(fixed)
  expect(fixed).toMatch(/^exec node -e /)
  const payload = remote.slice(fixed.length)
  expect(payload).toMatch(/^[a-zA-Z0-9_-]+$/)
  expect(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).toEqual({ argv, cwd })
})

it('persists reachability from a credentialed worker health check without starting a job', async () => {
  const { node, url } = await workerFixture()
  const checked = await mesh.testConnection(node.id)
  expect(checked.status).toBe('online')
  expect(checked.lastSeenAt).toBeGreaterThan(0)
  expect(mesh.get(node.id)).toEqual(checked)
  expect(mesh.leases(node.id)).toEqual([])

  mesh.save({ ...node, transport: { kind: 'http', url } })
  expect((await mesh.testConnection(node.id)).status).toBe('degraded')
  await new Promise<void>((resolve) => server?.close(() => resolve()))
  server = undefined
  expect((await mesh.testConnection(node.id)).status).toBe('offline')
})
