import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Node, Sha256, WorkerInputFile, WorkerReceipt, WorkerRequest } from '@conclave/protocol'
import { runInTransaction } from './sqlite-transaction'
import { commandBytes, executeCommand, snapshot, stagePath } from './node-transport'

class WorkerError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message)
  }
}

async function requestBody(request: IncomingMessage, limit: number) {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw new WorkerError(413, 'request-too-large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function replacePaths(value: unknown, copies: Map<string, string>): unknown {
  if (typeof value === 'string') return copies.get(value) ?? value
  if (Array.isArray(value)) return value.map((entry) => replacePaths(entry, copies))
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replacePaths(entry, copies)]))
  return value
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    )
  return JSON.stringify(value)
}

export class MeshWorker {
  readonly workerInstanceId: string
  constructor(
    private readonly db: DatabaseSync,
    private readonly directory: string,
    private readonly node: Node
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS worker_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS worker_runs (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS closed_runs (id TEXT PRIMARY KEY)`)
    this.workerInstanceId = runInTransaction(db, () => {
      db.prepare('INSERT OR IGNORE INTO worker_identity VALUES(1,?)').run(randomUUID())
      return z.string().uuid().parse(db.prepare('SELECT id FROM worker_identity').get()?.id)
    })
  }

  receipt(id: string) {
    const row = this.db.prepare('SELECT receipt FROM worker_runs WHERE id=?').get(id)
    return row ? WorkerReceipt.parse(JSON.parse(String(row.receipt))) : null
  }

  close(id: string) {
    return runInTransaction(this.db, () => {
      const job = this.receipt(id)
      if (job?.status === 'running') return { closed: false, status: job.status, error: 'run-already-active' }
      if (job) return { closed: true, status: job.status }
      const inserted = this.db.prepare('INSERT OR IGNORE INTO closed_runs VALUES (?)').run(id)
      return { closed: true, outcome: inserted.changes ? 'tombstoned' : 'already_tombstoned' }
    })
  }

  async submit(id: string, request: WorkerRequest) {
    const capability = this.node.capabilities.find((entry) => entry.id === request.capabilityId)
    if (!capability?.command?.length) throw new WorkerError(400, 'unknown-node-capability')
    const fingerprint = createHash('sha256').update(canonical(request)).digest('hex')
    const existing = () => {
      if (this.db.prepare('SELECT 1 FROM closed_runs WHERE id=?').get(id)) throw new WorkerError(409, 'run-closed')
      const row = this.db.prepare('SELECT fingerprint FROM worker_runs WHERE id=?').get(id)
      if (row && row.fingerprint !== fingerprint) throw new WorkerError(409, 'node-run-input-conflict')
      return this.receipt(id)
    }
    const previous = existing()
    if (previous) return previous
    const copies = new Map<string, string>()
    for (const input of request.verifiedInputs) {
      if (!Object.values(request.digest).includes(input.digest)) throw new WorkerError(400, 'unbound-artifact-digest')
      const physical = await this.readablePath(input.path, input.digest)
      const copy = await snapshot(path.join(this.directory, 'inputs', id), await readFile(physical), input.digest)
      copies.set(input.path, copy)
    }
    const params = z.record(z.string(), z.unknown()).parse(replacePaths(request.params, copies))
    const running: WorkerReceipt = { status: 'running', outputs: [] }
    const duplicate = runInTransaction(this.db, () => {
      const seen = existing()
      if (seen) return seen
      this.db.prepare('INSERT INTO worker_runs VALUES(?,?,?)').run(id, fingerprint, JSON.stringify(running))
      return null
    })
    if (duplicate) return duplicate
    const persist = (receipt: WorkerReceipt) =>
      this.db.prepare('UPDATE worker_runs SET receipt=? WHERE id=?').run(JSON.stringify(receipt), id)
    void executeCommand(this.node, capability.command, params, capability.timeoutMs)
      .then(async (receipt) => {
        for (const output of receipt.outputs) {
          output.uriOrPath = await this.putBlob(output.digest, await readFile(output.uriOrPath))
        }
        persist(receipt)
      })
      .catch((error: unknown) =>
        persist({
          status: 'failed',
          outputs: [],
          error: error instanceof Error ? error.message : 'node-command-failed'
        })
      )
    return running
  }

  private async readablePath(file: string, digest: string) {
    const physical = await realpath(file)
    if (physical === stagePath(this.directory, digest)) return physical
    if (this.node.sharedMountRoot) {
      const relative = path.relative(await realpath(this.node.sharedMountRoot), physical)
      if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
        return physical
    }
    throw new WorkerError(403, 'unshared-artifact')
  }

  async stageShared(file: string, digest: string) {
    return this.putBlob(digest, await readFile(await this.readablePath(file, digest)))
  }

  async probe() {
    const probe = this.node.idleProbe
    if (!probe?.command) throw new WorkerError(404, 'no-idle-probe')
    return z
      .record(z.string(), z.unknown())
      .parse(JSON.parse((await commandBytes(this.node, probe.command, '', 10_000)).toString()))
  }

  putBlob(digest: string, bytes: Buffer) {
    return snapshot(path.join(this.directory, 'staging'), bytes, digest)
  }
  readBlob(digest: string) {
    return readFile(stagePath(this.directory, digest))
  }
}

export function createMeshWorkerServer(worker: MeshWorker, token: string) {
  if (!token.trim()) throw new Error('missing-node-token')
  const expected = createHash('sha256')
    .update('Bearer ' + token)
    .digest()
  return createServer({ requestTimeout: 60_000 }, async (request, response) => {
    response.setHeader('content-type', 'application/json')
    response.setHeader('cache-control', 'no-store')
    const json = (code: number, body: object) => {
      response.writeHead(code)
      response.end(JSON.stringify({ workerInstanceId: worker.workerInstanceId, ...body }))
    }
    try {
      if (
        !timingSafeEqual(
          expected,
          createHash('sha256')
            .update(request.headers.authorization ?? '')
            .digest()
        )
      )
        throw new WorkerError(401, 'unauthorized')
      if (request.method === 'GET' && request.url === '/health') return json(200, {})
      if (request.method === 'GET' && request.url === '/idle-probe') return json(200, await worker.probe())
      if (request.method === 'POST' && request.url === '/stage-shared') {
        const input = WorkerInputFile.parse(JSON.parse((await requestBody(request, 16_384)).toString()))
        return json(200, { path: await worker.stageShared(input.path, input.digest) })
      }
      const blob = /^\/blobs\/([a-f0-9]{64})$/.exec(request.url ?? '')?.[1]
      if (blob && request.method === 'PUT')
        return json(200, { path: await worker.putBlob(blob, await requestBody(request, 512 * 1024 * 1024)) })
      if (blob && request.method === 'GET') {
        const bytes = await worker.readBlob(Sha256.parse(blob))
        response.setHeader('content-type', 'application/octet-stream')
        response.end(bytes)
        return
      }
      const match = /^\/runs\/([a-f0-9-]+)(\/close)?$/.exec(request.url ?? '')
      const id = z.string().uuid().safeParse(match?.[1])
      if (!id.success) throw new WorkerError(404, 'unknown-endpoint')
      if (request.headers['x-conclave-worker-instance'] !== worker.workerInstanceId)
        throw new WorkerError(409, 'worker-instance-mismatch')
      if (request.method === 'POST' && match?.[2]) {
        const result = worker.close(id.data)
        return json(result.closed ? 200 : 409, result)
      }
      if (!match?.[2] && request.method === 'GET') {
        const result = worker.receipt(id.data)
        if (!result) throw new WorkerError(404, 'run-not-found')
        return json(200, result)
      }
      if (!match?.[2] && request.method === 'PUT') {
        const input = WorkerRequest.parse(JSON.parse((await requestBody(request, 2 * 1024 * 1024)).toString()))
        const result = await worker.submit(id.data, input)
        return json(result.status === 'running' ? 202 : 200, result)
      }
      throw new WorkerError(405, 'method-not-allowed')
    } catch (error) {
      json(error instanceof WorkerError ? error.code : 400, {
        error: error instanceof Error ? error.message : 'node-request-failed'
      })
    }
  })
}
