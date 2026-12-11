import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SPACE_ID, initialAgentCliStatus, NodeInspection, PROTOCOL_VERSION, rpcNotifications, RpcFrame, type AgentCliStatus, type Conversation, type UsageWindow } from '@conclave/protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocket, type ClientOptions } from 'ws'
import { EnvironmentService } from './environment-check'
import { AgentCliMaintenance } from './agent-cli-maintenance'
import { coreFixtureToken, memoryConnection, openCore, type CoreFixtureServices } from '../test/core-rpc-fixture'
import { isCoreNode } from './core-node-endpoints'
import { claudeTranscripts } from './agents/claude/claude-transcripts'
import { SessionImports } from './session-imports'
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
let hubProject: string
let peerProject: string
let hub: TestCore
let peer: TestCore

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'conclave-federation-')))
  hubHome = join(root, 'hub')
  peerHome = join(root, 'peer')
  hubProject = join(root, 'hub-project')
  peerProject = join(root, 'peer-project')
  await Promise.all([mkdir(hubHome), mkdir(peerHome), mkdir(hubProject), mkdir(peerProject)])
  process.env.CONCLAVE_BUILD_INFO = join(root, 'build-info.json')
  await writeFile(process.env.CONCLAVE_BUILD_INFO, JSON.stringify({
    version: '0.2.0', commit: 'abc1234', builtAt: '2026-01-02T03:04:05.000Z'
  }))
  const usage = new UsageService({ claude: async () => ({ signedIn: true, windows: [monthly], plan: null }) }, () => {})
  const imports = (projects: string) => ({ store, conversations, home }: CoreFixtureServices) =>
    new SessionImports(store, conversations, home, [{ agent: 'claude', transcripts: claudeTranscripts(() => projects) }], [])
  hub = openCore(hubHome, { federate: true, imports: imports(join(root, 'hub-claude')) })
  peer = openCore(peerHome, { usage, agentCliMaintenance: true, imports: imports(join(root, 'peer-claude')) })
  transports.set('ws://peer.test/', () => memoryConnection(peer.http))
})

afterEach(async () => {
  try {
    await hub.close()
    await peer.close()
  } finally {
    vi.restoreAllMocks()
    transports.clear()
    delete process.env.CONCLAVE_BUILD_INFO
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

// A Claude Code session as the CLI writes one, in a folder the scan reads.
async function writeSession(projects: string, cwd: string, sessionId: string) {
  const folder = join(projects, '-work-app')
  await mkdir(folder, { recursive: true })
  const file = join(folder, `${sessionId}.jsonl`)
  const lines = [
    { type: 'user', uuid: 'u1', parentUuid: null, isSidechain: false, timestamp: '2026-10-01T10:00:01.000Z', cwd, sessionId, message: { role: 'user', content: 'Fix the build' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', isSidechain: false, timestamp: '2026-10-01T10:00:02.000Z', cwd, sessionId, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Fixed.' }] } }
  ]
  await writeFile(file, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`)
  return file
}

it('reports the paired Core build identity and reads an older node without one', async () => {
  await pair(null)
  const hello = await hub.rpc('system.hello', { protocolVersion: PROTOCOL_VERSION })
  expect(hello).toMatchObject({ commit: 'abc1234', builtAt: '2026-01-02T03:04:05.000Z' })
  const inspection = await hub.rpc('nodes.testConnection', { id: nodeId })
  expect(inspection.core).toMatchObject({
    commit: 'abc1234', builtAt: '2026-01-02T03:04:05.000Z', daemonSha256: null, pendingRestart: false
  })
  if (!inspection.core) throw new Error('Expected the paired Core inspection')
  expect(inspection.core.features).toContain('antigravity-client-bypass')
  const legacy = NodeInspection.parse({
    ...inspection,
    core: { ...inspection.core, features: undefined, commit: undefined, builtAt: undefined, daemonSha256: undefined, pendingRestart: undefined }
  })
  expect(legacy.core?.commit).toBeUndefined()
  expect(legacy.core?.features).toBeUndefined()
  expect(legacy.core?.pendingRestart).toBeUndefined()
})

it('refuses a worktree request before forwarding a create to an unsupported node', async () => {
  await pair(null)
  expect((await peer.rpc('system.hello', { protocolVersion: PROTOCOL_VERSION })).features).not.toContain('conversation-worktrees')
  const start = { agent: 'claude' as const, projectPaths: [peerProject], deferStart: true, nodeId }
  await expect(hub.frame('conversations.create', { ...start, worktree: true })).resolves.toMatchObject({
    error: { message: expect.stringContaining('Upgrade the remote Core'), data: { reason: 'worktree-unavailable' } }
  })
  expect(await peer.rpc('conversations.list', {})).toEqual([])
  await expect(hub.frame('lines.create', { dir: peerProject, nodeId, worktree: true })).resolves.toMatchObject({
    error: { message: expect.stringContaining('Upgrade the remote Core'), data: { reason: 'worktree-unavailable' } }
  })
  expect(await peer.rpc('conversations.list', {})).toEqual([])
  const created = await hub.rpc('conversations.create', start)
  expect(created).toMatchObject({ nodeId, workspacePath: peerProject })
})

it('reads a stage receipt over the routed conversation ID and leaves the receipt on its owner', async () => {
  await pair(null)
  expect((await hub.rpc('system.hello', { protocolVersion: 19 })).features).toContain('context-receipt')
  await writeFile(join(peerProject, 'AGENTS.md'), 'PRIVATE_PROJECT_BODY_327')
  const { id, remoteId } = await hub.rpc('conversations.create', { agent: 'claude', projectPaths: [peerProject], deferStart: true, nodeId, spaceId: DEFAULT_SPACE_ID })
  if (!remoteId) throw new Error('Expected a routed conversation')
  await expect(hub.rpc('conversations.contextReceipt', { id })).resolves.toBeNull()
  await hub.rpc('conversations.continue', { id })
  const receipt = await peer.rpc('conversations.contextReceipt', { id: remoteId })
  expect(receipt?.items).toContainEqual({ source: 'project-instructions', label: 'AGENTS.md', delivery: 'file', load: 'unverified', bytes: 24, sha256: expect.stringMatching(/^[a-f0-9]{12}$/) })
  expect(JSON.stringify(receipt)).not.toContain('PRIVATE_PROJECT_BODY_327')
  await expect(hub.rpc('conversations.contextReceipt', { id })).resolves.toEqual({ ...receipt, conversationId: id })
  await expect(hub.rpc('conversations.contextReceipt', { id, stageId: receipt?.stageId })).resolves.toEqual({ ...receipt, conversationId: id })
  await expect(hub.rpc('conversations.contextReceipt', { id, stageId: randomUUID() })).resolves.toBeNull()
  expect(hub.db.prepare('SELECT context_receipt_json FROM conversation_stages').all()).toEqual([])
})

it('forwards deleting an external session to the core that holds it', async () => {
  const remoteSession = randomUUID()
  const localSession = randomUUID()
  const remoteFile = await writeSession(join(root, 'peer-claude'), peerProject, remoteSession)
  const localFile = await writeSession(join(root, 'hub-claude'), hubProject, localSession)
  await pair(null)
  const scope = { nodeId, spaceId: DEFAULT_SPACE_ID }

  expect((await hub.rpc('sessionImports.list', scope)).sessions.map(session => session.sessionId)).toEqual([remoteSession])
  await expect(hub.rpc('sessionImports.delete', { ...scope, agent: 'claude', sessionId: remoteSession }))
    .resolves.toEqual({ ok: true, status: 'deleted' })
  await expect(stat(remoteFile)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await stat(localFile)).isFile()).toBe(true)
  expect((await hub.rpc('sessionImports.list', {})).sessions.map(session => session.sessionId)).toEqual([localSession])

  await expect(hub.rpc('sessionImports.delete', { ...scope, agent: 'claude', sessionId: remoteSession }))
    .resolves.toEqual({ ok: true, status: 'not-found' })
  await expect(hub.rpc('sessionImports.delete', { agent: 'claude', sessionId: localSession }))
    .resolves.toEqual({ ok: true, status: 'deleted' })
  await expect(stat(localFile)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('routes maintenance and publishes a node-tagged status with the routed upgrade terminal', async () => {
  await addHubSpace(otherSpace)
  await pair([otherSpace])
  const scope = { nodeId, spaceId: otherSpace }
  const status: AgentCliStatus = { ...initialAgentCliStatus('opencode'), canUpgrade: true, availability: 'available', revision: 1 }
  const list = vi.spyOn(AgentCliMaintenance.prototype, 'list').mockResolvedValue([status])
  const terminal = await peer.rpc('terminals.open', { cwd: peerProject })
  const running: AgentCliStatus = { ...status, phase: 'running', terminalId: terminal.id, revision: 2 }
  const upgrade = vi.spyOn(AgentCliMaintenance.prototype, 'upgrade').mockResolvedValue({ status: running, terminal })
  const cancel = vi.spyOn(AgentCliMaintenance.prototype, 'cancel').mockResolvedValue({ ...running, phase: 'cancelled', revision: 3 })
  const socket = new WebSocket(`ws://localhost/?token=${coreFixtureToken}`, { createConnection: () => memoryConnection(hub.http) })
  const frames: RpcFrame[] = []
  socket.on('message', bytes => frames.push(RpcFrame.parse(JSON.parse(String(bytes)))))
  try {
    await once(socket, 'open')
    await expect(hub.rpc('system.agentCliStatus', { ...scope, agent: 'opencode', refresh: true })).resolves.toEqual([status])
    expect(list).toHaveBeenCalledExactlyOnceWith('opencode', true)
    const forbidden = await hub.frame('system.upgradeAgentCli', { ...scope, spaceId: DEFAULT_SPACE_ID, agent: 'opencode' })
    expect(forbidden).toHaveProperty('error.data.reason', 'node-not-in-space')
    expect(upgrade).not.toHaveBeenCalled()
    const result = await hub.rpc('system.upgradeAgentCli', { ...scope, agent: 'opencode' })
    expect(upgrade).toHaveBeenCalledExactlyOnceWith('opencode')
    expect(result.terminal).toMatchObject({ ...scope, remoteId: terminal.id })
    if (!result.terminal) throw new Error('Expected a routed terminal')
    expect(result.status.terminalId).toBe(result.terminal.id)
    expect(result.terminal.id).not.toBe(terminal.id)
    list.mockResolvedValue([running])
    await expect(hub.rpc('system.agentCliStatus', scope)).resolves.toEqual([result.status])
    await expect(hub.rpc('sessions.attach', { sessionId: result.terminal.sessionId })).resolves.toMatchObject({ exited: false })
    const cancelled = await hub.rpc('system.cancelAgentCliUpgrade', { ...scope, agent: 'opencode' })
    expect(cancelled).toMatchObject({ phase: 'cancelled', terminalId: result.terminal.id })
    expect(cancel).toHaveBeenCalledExactlyOnceWith('opencode')
    const environment = await hub.rpc('system.environment', { ...scope })
    peer.broadcast('system.agentCliChanged', { status: { ...running, phase: 'cancelled', revision: 3 } })
    peer.broadcast('system.environmentChanged', { environment })
    await flushPeer()
    const forMethod = (method: string) => frames.flatMap(frame => 'method' in frame && frame.method === method ? [frame.params] : [])
    await expect.poll(() => forMethod('system.agentCliChanged').map(params => rpcNotifications['system.agentCliChanged'].parse(params)))
      .toContainEqual({ nodeId, status: cancelled })
    await expect.poll(() => forMethod('system.environmentChanged').map(params => rpcNotifications['system.environmentChanged'].parse(params)))
      .toContainEqual({ nodeId, environment })
  } finally { socket.terminate() }
})

it('routes catalog refreshes and tags changes from the paired Core once', async () => {
  await pair(null)
  const scope = { agent: 'pi', nodeId, spaceId: DEFAULT_SPACE_ID } as const
  const catalog = { models: [{ id: 'remote', label: 'Remote', isDefault: true, efforts: [], description: null }] }
  const lookup = vi.spyOn(peer.conversations, 'chatCatalog').mockResolvedValue(catalog)
  const socket = new WebSocket(`ws://localhost/?token=${coreFixtureToken}`, { createConnection: () => memoryConnection(hub.http) })
  const changes: unknown[] = []
  socket.on('message', bytes => {
    const frame = RpcFrame.parse(JSON.parse(String(bytes)))
    if ('method' in frame && frame.method === 'conversations.chatCatalogChanged') changes.push(frame.params)
  })
  try {
    await once(socket, 'open')
    await expect(hub.rpc('conversations.chatCatalog', { ...scope, refresh: false })).resolves.toEqual(catalog)
    expect(lookup).toHaveBeenLastCalledWith('pi', { refresh: undefined })
    await expect(hub.rpc('conversations.chatCatalog', { ...scope, refresh: true })).resolves.toEqual(catalog)
    expect(lookup).toHaveBeenLastCalledWith('pi', { refresh: true })
    peer.broadcast('conversations.chatCatalogChanged', { agent: 'pi', catalog, nodeId: 'nested' })
    peer.broadcast('conversations.chatCatalogChanged', { agent: 'pi', catalog })
    await flushPeer()
    await vi.waitFor(() => expect(changes).toEqual([{ agent: 'pi', catalog, nodeId }]))
  } finally { socket.terminate() }
})

it('installs a missing CLI using the paired Core terminal and leaves the hub untouched', async () => {
  await addHubSpace(otherSpace)
  await pair([otherSpace])
  const scope = { nodeId, spaceId: otherSpace }
  const command = 'echo fixture installer'
  vi.spyOn(EnvironmentService.prototype, 'check').mockResolvedValue({
    checks: [], searchPath: [], checkedAt: 0, cliInstallations: [{ agent: 'opencode', shell: 'bash', command }]
  })
  const terminal = await hub.rpc('system.installAgentCli', { ...scope, agent: 'opencode' })
  expect(terminal).toMatchObject({ ...scope, command })
  const [onPeer] = await peer.rpc('terminals.list', {})
  expect(onPeer).toMatchObject({ id: terminal.remoteId, command })
  await expect(hub.rpc('terminals.list', { nodeId: 'local' })).resolves.toEqual([])
})

it('registers bulk-upgrade logs in the initiating space when the peer announces the terminal', async () => {
  await addHubSpace(otherSpace)
  await pair(null)
  const scope = { nodeId, spaceId: otherSpace }
  const queue = vi.spyOn(AgentCliMaintenance.prototype, 'upgradeAll').mockResolvedValue({ queued: ['opencode'] })
  await expect(hub.rpc('system.upgradeAllAgentClis', { ...scope, agents: ['opencode'] })).resolves.toEqual({ queued: ['opencode'] })
  expect(queue).toHaveBeenCalledExactlyOnceWith(['opencode'])
  const remote = await peer.rpc('terminals.open', { cwd: peerProject })
  const running: AgentCliStatus = { ...initialAgentCliStatus('opencode'), phase: 'running', terminalId: remote.id }
  peer.broadcast('terminals.changed', { terminals: [remote] })
  peer.broadcast('system.agentCliChanged', { status: running })
  await flushPeer()
  const [terminal] = await hub.rpc('terminals.list', scope)
  expect(terminal).toMatchObject({ ...scope, remoteId: remote.id })
  await expect(hub.rpc('terminals.list', { spaceId: DEFAULT_SPACE_ID })).resolves.toEqual([])
})

it('forwards a peer Git invalidation once without echoing routed changes', async () => {
  await pair(null)
  const socket = new WebSocket(`ws://localhost/?token=${coreFixtureToken}`, { createConnection: () => memoryConnection(hub.http) })
  const changes: unknown[] = []
  socket.on('message', bytes => {
    const frame = RpcFrame.parse(JSON.parse(String(bytes)))
    if ('method' in frame && frame.method === 'git.changed') changes.push(frame.params)
  })
  try {
    await once(socket, 'open')
    peer.broadcast('git.changed', { nodeId: 'other-peer' })
    peer.broadcast('git.changed', {})
    await flushPeer()
    await vi.waitFor(() => expect(changes).toEqual([{ nodeId }]))
  } finally { socket.terminate() }
})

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
