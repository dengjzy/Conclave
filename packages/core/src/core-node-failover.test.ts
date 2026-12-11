import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Node, PROTOCOL_VERSION, RpcFrame } from '@conclave/protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { CoreDatabase } from './core-database'
import { CoreNodeFederation } from './core-node-federation'
import { isCoreNode } from './core-node-endpoints'
import { CredentialStore } from './credential-store'
import { FederatedRoutes } from './federated-routes'
import { NodeRegistry } from './node-registry'

const token = 'fixture-bearer'
const nodeHealth = { daemon: true, pty: true }
const cleanup: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener')
  return `http://127.0.0.1:${address.port}`
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}

async function refusedUrl() {
  const server = createServer()
  const url = await listen(server)
  await closeServer(server)
  return url
}

async function startPeer(serverVersion: string, rejectHello = false, features?: string[]) {
  const upgrades: (string | undefined)[] = []
  const healthRequests: (string | undefined)[] = []
  const methods: string[] = []
  const server = createServer((request, response) => {
    if (request.url === '/api/preview?path=%2Fpeer.png' && request.headers.authorization === `Bearer ${token}`) {
      return response.writeHead(200, { 'content-length': '4' }).end('peer')
    }
    if (request.url !== '/health') return response.writeHead(404).end()
    healthRequests.push(request.headers.authorization)
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end()
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }))
  })
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    upgrades.push(request.headers.authorization)
    if (request.headers.authorization !== `Bearer ${token}`) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    sockets.handleUpgrade(request, socket, head, peer => sockets.emit('connection', peer, request))
  })
  const results: Record<string, unknown> = {
    'system.hello': { serverVersion, protocolVersion: PROTOCOL_VERSION, features },
    'system.environment': { checks: [], searchPath: [], checkedAt: 0 },
    'system.nodeHealth': nodeHealth,
    'modelProviders.list': [],
    'conversations.list': [],
    'terminals.list': []
  }
  sockets.on('connection', socket => socket.on('message', bytes => {
    const request = RpcFrame.parse(JSON.parse(bytes.toString()))
    if (!('method' in request) || !('id' in request)) return
    const { id, method } = request
    methods.push(method)
    const result = (method === 'system.hello' && rejectHello) ? undefined : results[method]
    const body = result === undefined ? { error: { code: -32601, message: 'Unavailable' } } : { result }
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
  }))
  const url = await listen(server)
  cleanup.push(async () => {
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    await closeServer(server)
  })
  return { url, upgrades, healthRequests, methods, sockets }
}

async function startFederation() {
  const folder = await mkdtemp(join(tmpdir(), 'conclave-failover-'))
  const credentialsPath = join(folder, 'credentials.json')
  const dbPath = join(folder, 'core.db')
  cleanup.push(() => rm(folder, { recursive: true, force: true }))
  const open = async () => {
    const credentials = new CredentialStore(credentialsPath)
    await credentials.load()
    const db = new CoreDatabase(dbPath)
    const nodes = new NodeRegistry(db.database())
    const changes: string[] = []
    const federation = new CoreNodeFederation(nodes, new FederatedRoutes(db.database()), credentials, id => changes.push(id),
      (node, status) => nodes.setConnectionStatus(node, status), () => [], () => [])
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      federation.close()
      db.close()
    }
    cleanup.push(close)
    return { credentials, federation, nodes, changes, close }
  }
  return { ...await open(), open }
}

function coreNode(url: string, fallbackUrls?: string[]) {
  const node = Node.parse({ id: 'peer', label: 'Peer', transport: { kind: 'core', url, ...(fallbackUrls && { fallbackUrls }) } })
  if (!isCoreNode(node)) throw new Error('Expected a Core node')
  return node
}

async function waitForOnline(federation: CoreNodeFederation, nodes: NodeRegistry, url: string, timeout = 1_200) {
  await vi.waitFor(() => {
    expect(federation.describe(nodes.get('peer'))).toMatchObject({ status: 'online', hasCredential: true, activeUrl: new URL(url).href })
  }, { timeout })
}

it('fails over from a refused primary URL and uses the connected endpoint for RPC and health', async () => {
  const peer = await startPeer('fallback', false, ['file-preview'])
  const { federation, nodes } = await startFederation()
  const node = coreNode(await refusedUrl(), [peer.url, new URL(peer.url).href])
  const saved = await federation.save(node, token)
  expect(saved.hasCredential).toBe(true)
  await waitForOnline(federation, nodes, peer.url)
  expect(await federation.onNode(node, 'system.nodeHealth', {})).toEqual(nodeHealth)
  const preview = await federation.preview({ nodeId: node.id, path: '/peer.png' }, 'GET', AbortSignal.timeout(2000), false)
  expect(preview.status).toBe(200)
  expect(await preview.text()).toBe('peer')
  expect(await federation.inspect(node)).toMatchObject({
    status: 'online', activeUrl: new URL(peer.url).href,
    core: { serverVersion: 'fallback', activeUrl: new URL(peer.url).href, pty: true }
  })
  expect(peer.upgrades).toEqual([`Bearer ${token}`])
  expect(peer.healthRequests).toEqual([`Bearer ${token}`])
})

it('closes a WebSocket that rejects system.hello before moving to a fallback', async () => {
  const primary = await startPeer('primary', true)
  const fallback = await startPeer('fallback')
  const { federation, nodes } = await startFederation()
  await federation.save(coreNode(primary.url, [fallback.url]), token)
  await waitForOnline(federation, nodes, fallback.url)
  expect(primary.methods).toEqual(['system.hello'])
  await vi.waitFor(() => expect(primary.sockets.clients.size).toBe(0))
})

it('preserves the credential on an explicit URL edit and reconnects after a restart', async () => {
  const primary = await startPeer('primary')
  const replacement = await startPeer('replacement')
  const { credentials, federation, nodes, close, open } = await startFederation()
  await federation.save(coreNode(primary.url), token)
  await waitForOnline(federation, nodes, primary.url)

  const replacementNode = coreNode(replacement.url, [primary.url])
  const saved = await federation.save({ ...replacementNode, activeUrl: primary.url, tunnelState: 'error', tunnelError: 'stale', hasCredential: false }, undefined, true)
  expect(saved).toMatchObject({ hasCredential: true })
  expect(saved.tunnelState).toBeUndefined()
  expect(saved.tunnelError).toBeUndefined()
  expect(nodes.get('peer').activeUrl).toBeUndefined()
  const authorized = [new URL(replacement.url).href, new URL(primary.url).href]
  expect(credentials.get('core-node', 'peer/peer')?.payload).toEqual({ token, url: replacement.url, urls: JSON.stringify(authorized) })
  await waitForOnline(federation, nodes, replacement.url)
  expect(replacement.upgrades).toEqual([`Bearer ${token}`])
  await expect(federation.preview({ nodeId: replacementNode.id, path: '/peer.png' }, 'GET', AbortSignal.timeout(2000), false))
    .rejects.toMatchObject({ reason: 'node-preview-unavailable' })

  close()
  const reopened = await open()
  expect(reopened.nodes.get('peer').transport).toEqual(replacementNode.transport)
  expect(reopened.nodes.get('peer').status).toBe('online')
  expect(reopened.federation.describe(reopened.nodes.get('peer')).activeUrl).toBeUndefined()
  expect(reopened.changes).toEqual([])
  await waitForOnline(reopened.federation, reopened.nodes, replacement.url, 3_000)
  expect(reopened.changes).toContain('peer')
  expect(replacement.upgrades).toEqual([`Bearer ${token}`, `Bearer ${token}`])
})

it.each(['primary', 'fallback'])('revokes an existing credential when an unapproved %s URL is added', async changed => {
  const peer = await startPeer('primary')
  const unapproved = await startPeer('unapproved')
  const { credentials, federation, nodes } = await startFederation()
  await federation.save(coreNode(peer.url), token)
  await waitForOnline(federation, nodes, peer.url)

  const node = changed === 'primary' ? coreNode(unapproved.url) : coreNode(peer.url, [unapproved.url])
  const saved = await federation.save(node, undefined)
  expect(saved.hasCredential).toBe(false)
  expect(saved.activeUrl).toBeUndefined()
  expect(credentials.get('core-node', 'peer/peer')).toBeNull()
  await expect(federation.onNode(node, 'system.nodeHealth', {})).rejects.toMatchObject({ reason: 'node-credential-unavailable' })
  expect(unapproved.upgrades).toEqual([])
})

it('accepts a legacy single-URL credential without changing the credential file format', async () => {
  const peer = await startPeer('legacy')
  const { credentials, federation, nodes } = await startFederation()
  await credentials.set('core-node', 'peer/peer', { kind: 'bearer', payload: { token, url: peer.url }, account: null, updatedAt: 0 })
  const node = coreNode(new URL(peer.url).href)
  expect(await federation.save(node, undefined)).toMatchObject({ hasCredential: true })
  await waitForOnline(federation, nodes, peer.url)
  expect(credentials.get('core-node', 'peer/peer')?.payload).toEqual({ token, url: peer.url })
})

it('inspects a managed tunnel through an existing loopback listener and leaves it open on deletion', async () => {
  const peer = await startPeer('external')
  const { federation, nodes } = await startFederation()
  const base = coreNode(peer.url)
  const node = { ...base, transport: { ...base.transport, sshTarget: { host: 'unused.invalid', remotePort: 43_551, manageTunnel: true } } }
  await federation.save(node, token)
  expect(await federation.inspect(node)).toMatchObject({ status: 'online', tunnelState: 'active', core: { serverVersion: 'external' } })
  expect(nodes.get(node.id)).toMatchObject({ transport: node.transport })
  expect(nodes.get(node.id).tunnelState).toBeUndefined()
  await federation.remove(node.id)
  const health = await fetch(new URL('/health', peer.url), { headers: { authorization: `Bearer ${token}` } })
  expect(health.ok).toBe(true)
})
