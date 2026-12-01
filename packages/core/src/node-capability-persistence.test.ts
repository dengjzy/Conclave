import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PluginInfo } from '@conclave/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CapabilityNode } from './capability-node'
import { CapabilityRuns } from './capability-runs'
import { contactCapabilityNode, readCapabilityNodes, type RemoteNode } from './capability-runs-remote'
import { TaskStore } from './task-store'
import { WorkbenchStore } from './workbench-store'

const audioBase64 = 'UklGRjQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA'
const segments = [{ startMs: 25, endMs: 300, text: 'test' }]
const action = { id: 'interview', title: '采访转写', capability: 'audio.transcribe.v1' }

describe('workbench capability runs', () => {
  let home: string
  let tasks: TaskStore
  let spaces: WorkbenchStore
  let runs: CapabilityRuns | undefined
  let server: Server | undefined
  let taskId: string
  let spaceId: string
  let enabled = true
  let localCalls = 0

  function openStores() {
    const file = path.join(home, 'conclave.db')
    tasks = new TaskStore(file)
    spaces = new WorkbenchStore(file)
    spaces.setPluginProvider(() => [PluginInfo.parse({
      id: 'test.studio', version: '1.0.0', enabled, sources: [], versions: ['1.0.0'], origin: { kind: 'bundled' }, problem: null,
      workbench: { templateId: 'studio', name: 'Studio', capabilityActions: [action] }
    })])
  }

  function openService(nodes: RemoteNode[] = []) {
    runs = new CapabilityRuns(tasks, spaces, () => new CapabilityNode(path.join(home, 'node'), async () => {
      localCalls++
      return segments
    }), nodes)
    runs.recover()
    return runs
  }

  beforeEach(async () => {
    enabled = true
    localCalls = 0
    home = await mkdtemp(path.join(os.tmpdir(), 'conclave-capability-'))
    openStores()
    spaceId = spaces.save({ name: 'Editorial', templateId: 'studio' }).id
    taskId = tasks.create('Edit interview').id
    tasks.update(taskId, { spaceId })
  })

  afterEach(async () => {
    await runs?.close()
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server?.close(() => resolve()))
    }
    server = undefined
    spaces.close()
    tasks.close()
    await rm(home, { recursive: true, force: true })
  })

  it('scopes submissions and persisted reviews to the task and keeps history after disabling the template', async () => {
    const service = openService()
    const other = tasks.create('Unrelated work').id
    const input = { taskId, actionId: action.id, nodeId: 'local', audioBase64, requestId: randomUUID() }
    expect(() => service.start({ ...input, nodeId: 'unknown' })).toThrow('capability-node-unavailable')
    expect(() => service.start({ ...input, audioBase64: 'bad' })).toThrow(/WAV/)
    expect(() => service.start({ ...input, taskId: other })).toThrow('capability-action-unavailable')
    const run = service.start(input)
    expect(service.start(input).id).toBe(run.id)
    expect(() => service.start({ ...input, taskId: other })).toThrow('capability-request-conflict')
    expect(() => service.review(taskId, run.id)).toThrow('capability-review-unavailable')
    await expect.poll(() => service.list(taskId).runs[0]?.status, { timeout: 5000 }).toBe('succeeded')
    expect(localCalls).toBe(1)
    expect(service.list(other).runs).toEqual([])
    expect(() => service.review(other, run.id)).toThrow('capability-review-unavailable')
    const reviewed = service.review(taskId, run.id)
    expect(reviewed).toMatchObject({ id: run.id, reviewedAt: expect.any(Number), segments, nodeLabel: '本机' })
    expect(service.review(taskId, run.id)).toEqual(reviewed)
    await service.close()
    spaces.close()
    tasks.close()
    openStores()
    enabled = false
    const reopened = openService()
    expect(reopened.list(taskId).runs).toEqual([reviewed])
    expect(reopened.start(input)).toEqual(reviewed)
    expect(() => reopened.start({ ...input, requestId: randomUUID() })).toThrow('capability-action-unavailable')
    expect(tasks.database().prepare('SELECT audio_base64 FROM capability_runs').get()?.audio_base64).toBeNull()
  })

  it('recovers the remote result with the original ID after losing the submission response', async () => {
    const calls: string[] = []
    let submission: unknown
    server = createServer(async (request, response) => {
      if (request.headers.authorization !== 'Bearer test-secret') {
        response.writeHead(401).end()
        return
      }
      calls.push(`${request.method} ${request.url}`)
      if (request.method === 'PUT') {
        const chunks = []
        for await (const part of request) chunks.push(part)
        submission = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        response.destroy()
      } else {
        response.end(JSON.stringify({ status: 'succeeded', segments }))
      }
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    const config = { id: 'studio', label: 'Studio server', url: `http://127.0.0.1:${address.port}`, token: 'test-secret', spaces: [spaceId] }
    let service = openService([config])
    const input = { taskId, actionId: action.id, nodeId: config.id, audioBase64, requestId: randomUUID() }
    const sibling = spaces.save({ name: 'Research', templateId: 'studio' })
    const other = tasks.create('Other interview').id
    tasks.update(other, { spaceId: sibling.id })
    expect(service.list(other).nodes.map(({ id }) => id)).toEqual(['local'])
    expect(() => service.start({ ...input, taskId: other })).toThrow('capability-node-unavailable')
    expect(service.list(taskId).nodes).toContainEqual({ id: 'studio', label: 'Studio server' })
    const run = service.start(input)
    await expect.poll(() => service.list(taskId).runs[0]?.status, { timeout: 5000 }).toBe('unreachable')
    expect(submission).toEqual({ capability: 'audio.transcribe.v1', audioBase64 })
    await service.close()
    spaces.close()
    tasks.close()
    openStores()
    service = openService([config])
    await expect.poll(() => service.list(taskId).runs[0]?.status, { timeout: 5000 }).toBe('succeeded')
    expect(service.start(input)).toMatchObject({ id: run.id, nodeLabel: config.label, segments })
    expect(calls).toEqual([`PUT /runs/${run.id}`, `GET /runs/${run.id}`])
  })

  it('finishes refused requests, retries transient responses and stops dispatch after revocation', async () => {
    let status = 401
    let submissions = 0
    server = createServer((_request, response) => {
      submissions++
      response.writeHead(status).end('Private diagnostic')
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    const config = { id: 'studio', label: 'Worker', url: `http://127.0.0.1:${address.port}`, token: 'secret', spaces: [spaceId] }
    const service = openService([config])
    const start = () => service.start({ taskId, actionId: action.id, nodeId: config.id, audioBase64, requestId: randomUUID() })
    const stored = (id: string) => tasks.database().prepare('SELECT audio_base64, next_poll_at FROM capability_runs WHERE id = ?').get(id)
    for (const rejection of [400, 401, 403, 409]) {
      status = rejection
      const run = start()
      await expect.poll(() => service.list(taskId).runs.find((r) => r.id === run.id)).toMatchObject({
        status: 'failed', error: `执行节点拒绝此次转写请求（HTTP ${status}）。`
      })
      expect(stored(run.id)).toEqual({ audio_base64: null, next_poll_at: null })
    }
    const retrying = []
    for (const transient of [408, 429, 503]) {
      status = transient
      const run = start()
      retrying.push(run.id)
      await expect.poll(() => service.list(taskId).runs.find((r) => r.id === run.id)?.status).toBe('unreachable')
      expect(stored(run.id)?.audio_base64).toBe(audioBase64)
    }
    await service.close()
    const reopened = openService([{ ...config, spaces: [] }])
    expect(submissions).toBe(7)
    for (const id of retrying) {
      expect(reopened.list(taskId).runs.find((run) => run.id === id)).toMatchObject({ status: 'failed', error: expect.stringContaining('空间') })
      expect(stored(id)).toEqual({ audio_base64: null, next_poll_at: null })
    }
  })

  it('rejects non-loopback plaintext, reserved node IDs and credential-bearing redirects', async () => {
    const file = path.join(home, 'workbench-nodes.json')
    const node = { id: 'worker', label: 'Worker', url: 'https://worker.example', token: 'secret', spaces: [spaceId] }
    expect(await readCapabilityNodes(file)).toEqual([])
    await writeFile(file, JSON.stringify({ nodes: [node] }))
    expect(await readCapabilityNodes(file)).toEqual([node])
    for (const patch of [{ url: 'http://192.168.0.1' }, { id: 'local' }, { url: 'https://user:secret@worker.example' }]) {
      await writeFile(file, JSON.stringify({ nodes: [{ ...node, ...patch }] }))
      await expect(readCapabilityNodes(file)).rejects.toThrow(/^Invalid workbench-nodes.json/)
    }
    let redirected = false
    server = createServer((request, response) => {
      if (request.url === '/elsewhere') redirected = true
      response.writeHead(307, { location: '/elsewhere' }).end()
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    await expect(contactCapabilityNode({ ...node, url: `http://127.0.0.1:${address.port}` }, randomUUID(), new AbortController().signal)).resolves.toMatchObject({ status: 'failed' })
    expect(redirected).toBe(false)
  })
})
