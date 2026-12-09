import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SPACE_ID, type Conversation, type UsageWindow } from '@conclave/protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClientOptions } from 'ws'
import { coreFixtureToken, memoryConnection, openCore } from '../test/core-rpc-fixture'
import { isCoreNode } from './core-node-endpoints'
import { UsageService } from './usage-service'

const transports = vi.hoisted(() => new Map<string, () => Socket>())
vi.mock('ws', async importOriginal => {
  const ws = await importOriginal<typeof import('ws')>()
  return {
    ...ws,
    WebSocket: class extends ws.WebSocket {
      constructor(url: string | URL, options?: ClientOptions) {
        const createConnection = transports.get(String(url))
        super(url, createConnection ? { ...options, createConnection } : options)
      }
    }
  }
})

const peerUrl = 'http://peer.test/'
const nodeId = 'peer'
const otherSpace = 'other'
const hubSpace = 'hub-work'
const transport = { kind: 'core', url: peerUrl } as const
const monthly: UsageWindow = { kind: 'monthly', model: null, usedPercent: 28, windowMinutes: 43_200, resetsAt: null }
type TestCore = ReturnType<typeof openCore>

let root: string
let hubHome: string
let peerHome: string
let hub: TestCore
let peer: TestCore

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'conclave-federation-')))
  hubHome = join(root, 'hub')
  peerHome = join(root, 'peer')
  await Promise.all([mkdir(hubHome), mkdir(peerHome)])
  hub = openCore(hubHome, { federate: true })
  const usage = new UsageService({ claude: async () => ({ signedIn: true, windows: [monthly], plan: null }) }, () => {})
  peer = openCore(peerHome, { usage })
  transports.set('ws://peer.test/', () => memoryConnection(peer.http))
})

afterEach(async () => {
  try {
    await hub.close()
    await peer.close()
  } finally {
    transports.clear()
    await rm(root, { recursive: true, force: true })
  }
})

function createPeerConversation() {
  return peer.rpc('conversations.create', { agent: 'claude', projectPaths: [peerHome], deferStart: true })
}

// What an agent on another core does with `conclave line`: a Line naming the Line that opened it.
function spawnPeerLine(parentId: string, node = nodeId, home = peerHome) {
  return hub.rpc('conversations.create', {
    agent: 'claude', projectPaths: [home], deferStart: true, nodeId: node, spaceId: DEFAULT_SPACE_ID,
    origin: { source: 'conclave://line', externalId: parentId }
  })
}

async function flushPeer() {
  const node = await hub.rpc('nodes.get', { id: nodeId })
  if (!hub.federation || !isCoreNode(node)) throw new Error('Expected a paired Core node')
  await hub.federation.onNode(node, 'conversations.list', {})
}

async function pair(allowedSpaces: string[] | null) {
  await hub.rpc('nodes.save', { id: nodeId, label: 'Peer', transport, token: coreFixtureToken, allowedSpaces })
  await flushPeer()
}

async function mirrored(spaceId?: string) {
  return (await hub.rpc('conversations.list', { spaceId })).filter(conversation => conversation.nodeId === nodeId)
}

async function addHubSpace(id: string) {
  const initial = (await hub.rpc('workbenchesV2.list', {})).find(space => space.id === DEFAULT_SPACE_ID)
  if (!initial) throw new Error('Expected the default workbench')
  await hub.rpc('workbenchesV2.save', { ...initial, id, name: id })
}

it('refreshes and lists scoped usage on the paired Core over RPC', async () => {
  await addHubSpace(otherSpace)
  await pair([otherSpace])
  const scope = { nodeId, spaceId: otherSpace, windowKinds: ['monthly'] }

  const refreshed = await hub.rpc('usage.refresh', scope)
  expect(refreshed).toMatchObject([{ agent: 'claude', windows: [monthly] }])
  await expect(hub.rpc('usage.list', scope)).resolves.toEqual(refreshed)
  await expect(hub.rpc('usage.list', { windowKinds: scope.windowKinds })).resolves.toEqual([])
})

it.each([
  { restriction: 'unrestricted', allowedSpaces: null, admitted: DEFAULT_SPACE_ID },
  { restriction: 'single space', allowedSpaces: [otherSpace], admitted: otherSpace },
  { restriction: 'multiple spaces', allowedSpaces: [otherSpace, DEFAULT_SPACE_ID], admitted: null },
  { restriction: 'no spaces', allowedSpaces: [], admitted: null }
])('discovers only active standalone conversations for a node with $restriction', async ({ allowedSpaces, admitted }) => {
  await addHubSpace(otherSpace)
  const existing = await createPeerConversation()
  const archived = await createPeerConversation()
  await peer.rpc('conversations.setArchived', { id: archived.id, archived: true })
  await pair(allowedSpaces)
  const live = await createPeerConversation()
  const ineligible: Partial<Conversation>[] = [
    { archivedAt: 0 }, { deletion: { state: 'running' } }, { deletion: { state: 'failed' } },
    { taskId: 'task' }, { discussionId: randomUUID() }, { workflowManaged: true },
    { parentConversationId: existing.id }, { squadRunId: randomUUID() }, { routineId: randomUUID() },
    { helperOf: existing.id }
  ]
  for (const fields of ineligible) {
    peer.broadcast('conversations.changed', { conversation: { ...live, ...fields, id: randomUUID() } })
  }
  await flushPeer()

  const routes = await mirrored()
  const remoteIds = [existing.id, live.id].sort()
  expect(routes.map(route => route.remoteId).sort()).toEqual(admitted === null ? [] : remoteIds)
  expect(routes.map(route => route.spaceId)).toEqual(admitted === null ? [] : [admitted, admitted])
  expect((await mirrored(DEFAULT_SPACE_ID)).map(route => route.remoteId).sort()).toEqual(admitted === DEFAULT_SPACE_ID ? remoteIds : [])
  expect((await mirrored(otherSpace)).map(route => route.remoteId).sort()).toEqual(admitted === otherSpace ? remoteIds : [])
})

it('keeps explicit hub creations in the requested space when the peer notifies before replying', async () => {
  await addHubSpace(hubSpace)
  await pair(null)
  const scope = { nodeId, spaceId: hubSpace }
  const [standalone, line] = await Promise.all([
    hub.rpc('conversations.create', { agent: 'claude', projectPaths: [peerHome], deferStart: true, ...scope }),
    hub.rpc('lines.create', { agent: 'claude', dir: peerHome, ...scope })
  ])
  expect(standalone).toMatchObject(scope)
  expect(line.conversation).toMatchObject(scope)
  expect((await mirrored(hubSpace)).map(route => route.id).sort()).toEqual([standalone.id, line.conversation.id].sort())
  expect(await mirrored(DEFAULT_SPACE_ID)).toEqual([])

  await addHubSpace(otherSpace)
  await pair([otherSpace])
  expect(await mirrored()).toEqual([])
  expect(hub.federation?.routes.all('conversation').map(({ id }) => id).sort()).toEqual([standalone.id, line.conversation.id].sort())
})

it('prefers live changes and deletions over an older discovery snapshot', async () => {
  const [archived, deleted, renamed] = await Promise.all([
    createPeerConversation(), createPeerConversation(), createPeerConversation()
  ])
  const latestArchive = await peer.rpc('conversations.setArchived', { id: archived.id, archived: true })
  await peer.rpc('conversations.delete', { id: deleted.id })
  const latestTitle = await peer.rpc('conversations.rename', { id: renamed.id, title: 'Latest title' })

  vi.spyOn(peer.conversations, 'list').mockImplementationOnce(() => {
    peer.broadcast('conversations.changed', { conversation: latestArchive })
    peer.broadcast('conversations.deleted', { id: deleted.id })
    peer.broadcast('conversations.changed', { conversation: latestTitle })
    return [archived, deleted, renamed]
  })
  await pair(null)

  expect(await mirrored(DEFAULT_SPACE_ID)).toMatchObject([{ remoteId: renamed.id, title: 'Latest title' }])
})

it('persists discovered routes across restart and removes the remote conversation when deleted by the hub', async () => {
  const remote = await createPeerConversation()
  await pair(null)
  const [route] = await mirrored(DEFAULT_SPACE_ID)
  if (!route) throw new Error('Expected a discovered conversation')
  expect(route).toMatchObject({ remoteId: remote.id, nodeOffline: false })

  await hub.close()
  hub = openCore(hubHome, { federate: true })
  expect(await mirrored(DEFAULT_SPACE_ID)).toMatchObject([{ id: route.id, remoteId: remote.id, nodeOffline: true }])
  await pair(null)
  expect(await mirrored(DEFAULT_SPACE_ID)).toMatchObject([{ id: route.id, remoteId: remote.id, nodeOffline: false }])

  await expect(hub.rpc('conversations.delete', { id: route.id })).resolves.toEqual({ ok: true })
  expect(await peer.rpc('conversations.list', {})).toEqual([])
  await pair(null)
  expect(await mirrored(DEFAULT_SPACE_ID)).toEqual([])
})

it('deletes the Lines a deleted Line spawned on other cores, down the chain of cores', async () => {
  const thirdHome = join(root, 'third')
  await mkdir(thirdHome)
  const third = openCore(thirdHome)
  transports.set('ws://third.test/', () => memoryConnection(third.http))
  try {
    await pair(null)
    await hub.rpc('nodes.save', {
      id: 'third', label: 'Third', transport: { kind: 'core', url: 'http://third.test/' }, token: coreFixtureToken
    })
    const parent = (await hub.rpc('lines.create', { agent: 'claude', dir: hubHome })).conversation
    const child = await spawnPeerLine(parent.id)
    const childRemoteId = child.remoteId
    if (!childRemoteId) throw new Error('Expected a mirrored conversation')
    // The Line on the third core was opened by the caller's view of the child, as its CLI sees it.
    const grandchild = await spawnPeerLine(childRemoteId, 'third', thirdHome)
    const bridge = await hub.rpc('conversations.create', {
      agent: 'claude', projectPaths: [peerHome], deferStart: true, nodeId, spaceId: DEFAULT_SPACE_ID,
      origin: { source: 'conclave://inbox', externalId: parent.id }
    })

    await expect(hub.rpc('conversations.delete', { id: parent.id })).resolves.toEqual({ ok: true })

    expect(await peer.rpc('conversations.list', {})).toEqual([expect.objectContaining({ id: bridge.remoteId })])
    expect(await third.rpc('conversations.list', {})).toEqual([])
    expect(hub.federation?.routes.all('conversation').map(route => route.remoteId)).toEqual([bridge.remoteId])
    const remaining = (await hub.rpc('conversations.list', {})).map(conversation => conversation.id)
    expect(remaining).toContain(bridge.id)
    expect(remaining).not.toContain(parent.id)
    expect(remaining).not.toContain(child.id)
    expect(remaining).not.toContain(grandchild.id)
  } finally {
    transports.delete('ws://third.test/')
    await third.close()
  }
})

it('deletes the Lines a Line deleted on its own core spawned on other cores', async () => {
  const thirdHome = join(root, 'third')
  await mkdir(thirdHome)
  const third = openCore(thirdHome)
  transports.set('ws://third.test/', () => memoryConnection(third.http))
  try {
    await pair(null)
    await hub.rpc('nodes.save', {
      id: 'third', label: 'Third', transport: { kind: 'core', url: 'http://third.test/' }, token: coreFixtureToken
    })
    const remoteParent = await createPeerConversation()
    const [route] = (await mirrored(DEFAULT_SPACE_ID)).filter(conversation => conversation.remoteId === remoteParent.id)
    if (!route) throw new Error('Expected a mirrored conversation')
    await spawnPeerLine(route.id, 'third', thirdHome)

    await expect(hub.rpc('conversations.delete', { id: route.id })).resolves.toEqual({ ok: true })

    expect(await peer.rpc('conversations.list', {})).toEqual([])
    expect(await third.rpc('conversations.list', {})).toEqual([])
    expect(hub.federation?.routes.all('conversation')).toEqual([])
  } finally {
    transports.delete('ws://third.test/')
    await third.close()
  }
})

it('keeps the local deletion when the core holding a child Line cannot be reached', async () => {
  await pair(null)
  const parent = (await hub.rpc('lines.create', { agent: 'claude', dir: hubHome })).conversation
  const child = await spawnPeerLine(parent.id)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    transports.set('ws://peer.test/', () => { throw new Error('peer offline') })
    await hub.rpc('nodes.save', { id: nodeId, label: 'Peer', transport, token: coreFixtureToken })

    await expect(hub.rpc('conversations.delete', { id: parent.id })).resolves.toEqual({ ok: true })
    expect(await hub.rpc('conversations.list', {})).not.toContainEqual(expect.objectContaining({ id: parent.id }))
    // The unreachable child keeps its Line here, because it still has one there.
    expect(hub.federation?.routes.all('conversation').map(route => route.remoteId)).toEqual([child.remoteId])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('peer Line deletion failed'), nodeId, child.remoteId, expect.anything())
  } finally {
    warn.mockRestore()
  }
})
