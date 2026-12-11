import { canReuseConversation, CoreNodeUrl, DEFAULT_SPACE_ID, rpcNotifications, type AgentCliStatus, type AgentKind, type ChatItem, type Conversation, type Node, type NodeInspection, type RpcMethod, type RpcNotificationName, type RpcNotificationParams, type RpcParsedParams, type RpcResult, type Terminal } from '@conclave/protocol'
import { z } from 'zod'
import type { CredentialStore } from './credential-store'
import { CoreNodeClient, type RequiredFeature } from './core-node-client'
import { coreUrls, isCoreNode, type RoutedNode } from './core-node-endpoints'
import { CoreNodeTunnelSupervisor } from './core-node-tunnel'
import { FederatedRoutes, type FederatedRoute } from './federated-routes'
import type { NodeRegistry } from './node-registry'
import { peerLineParentId } from './peer-line-origin'
import { Rejection } from './rejection'
import { requireNativeModel } from './retired-rpc'
import type { Connection } from './rpc-server'
import type { RemoteFilePreview } from './file-preview'

type Scope = { nodeId?: string; spaceId?: string }
type TerminalChunk = { data: string; offset: number }
// Older v19 peers may still accept these on a retired route.
const nativeConversationMethods = new Set<RpcMethod>([
  'conversations.continue', 'conversations.send', 'conversations.submit', 'conversations.fork',
  'conversations.sendQueued', 'conversations.retryTurn', 'conversations.retryUsageLimit',
  'conversations.respond', 'conversations.setOption', 'conversations.translate', 'git.commitMessage'
])

type PendingConversationRoutes = { requests: number; discoveries: Map<string, Conversation> }
export { isCoreNode } from './core-node-endpoints'

const credentialUrls = z.array(CoreNodeUrl)

function key(node: RoutedNode): string { return `${node.id}/${node.transport.credentialKey ?? node.id}` }

function discoverySpace(node: Node): string | null {
  if (node.allowedSpaces === null) return DEFAULT_SPACE_ID
  return node.allowedSpaces.length === 1 ? node.allowedSpaces[0] ?? null : null
}

function boundUrls(payload: Record<string, string>): string[] {
  try {
    const urls = credentialUrls.safeParse(payload.urls === undefined ? (payload.url ? [payload.url] : []) : JSON.parse(payload.urls))
    return urls.success ? urls.data.map(url => new URL(url).href) : []
  } catch { return [] }
}

export class CoreNodeFederation {
  private readonly clients = new Map<string, CoreNodeClient>()
  private readonly bulkCliSpaces = new Map<string, Map<AgentKind, string>>()
  private readonly remoteTerminals = new Map<string, Terminal[]>()
  private readonly terminalOffsets = new Map<string, number>()
  private readonly terminalReplays = new Map<string, TerminalChunk[]>()
  private readonly observedConnections = new WeakSet<Connection>()
  private readonly reconnect = setInterval(() => this.refresh(), 1_500)
  private readonly chatWrites = new Map<string, { page: RpcResult<'conversations.watchChat'>; timer: NodeJS.Timeout }>()
  private readonly pendingConversationRoutes = new Map<string, PendingConversationRoutes>()
  private readonly conversationReconciles = new Map<string, Set<string>>()
  private readonly tunnels: CoreNodeTunnelSupervisor
  private readonly editingConnections = new Set<string>()
  private edits: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(
    private readonly nodes: NodeRegistry,
    readonly routes: FederatedRoutes,
    private readonly credentials: CredentialStore,
    private readonly nodeChanged: (id: string) => void,
    private readonly setStatus: (node: Node, status: Node['status']) => void,
    private readonly connections: () => Iterable<Connection>,
    private readonly nativeTerminals: () => Terminal[]
  ) {
    this.tunnels = new CoreNodeTunnelSupervisor({ onChange: nodeChanged })
    this.reconnect.unref()
  }

  describe(node: Node): Node {
    if (!isCoreNode(node)) return node
    const client = this.clients.get(node.id)
    return {
      ...node,
      hasCredential: Boolean(this.token(node)),
      activeUrl: client?.compatible && !this.editingConnections.has(node.id) ? client.activeUrl : undefined,
      ...(node.transport.sshTarget?.manageTunnel ? this.tunnels.status(node.id) : undefined)
    }
  }

  private token(node: RoutedNode): string | undefined {
    const payload = this.credentials.get('core-node', key(node))?.payload
    if (!payload?.token) return undefined
    const authorized = boundUrls(payload)
    return coreUrls(node).every(url => authorized.includes(url)) ? payload.token : undefined
  }

  save(input: Node, token: string | undefined, keepCredential = false): Promise<Node> {
    const { activeUrl: _activeUrl, tunnelState: _tunnelState, tunnelError: _tunnelError, hasCredential: _hasCredential, ...node } = input
    const edit = this.edits.then(async () => {
      const previous = this.nodes.list().find(entry => entry.id === node.id)
      const previousToken = previous && isCoreNode(previous) ? this.credentials.get('core-node', key(previous))?.payload.token : undefined
      if (token && !isCoreNode(node)) throw new Rejection('node-not-core')
      const effectiveToken = token ?? (keepCredential ? previousToken : undefined)
      const connectionChanged = Boolean(effectiveToken || !previous || JSON.stringify(previous.transport) !== JSON.stringify(node.transport))
      const saved = this.nodes.save(isCoreNode(node)
        ? { ...node, status: connectionChanged ? 'unknown' : previous?.status ?? 'unknown', lastSeenAt: previous?.lastSeenAt ?? null }
        : node)
      if (connectionChanged) {
        this.editingConnections.add(node.id)
        this.drop(node.id)
      }
      let current: Node | undefined = saved
      try {
        if (isCoreNode(saved) && effectiveToken) {
          await this.credentials.set('core-node', key(saved), {
            kind: 'bearer', payload: { token: effectiveToken, url: saved.transport.url, urls: JSON.stringify(coreUrls(saved)) },
            account: null, updatedAt: Date.now()
          }).catch(() => {
            if (previous) this.nodes.save(previous)
            else this.nodes.delete(node.id)
            current = previous
            throw new Rejection('node-credential-write-failed')
          })
        }
        if (previous && isCoreNode(previous) && (!isCoreNode(saved) || key(previous) !== key(saved) || !this.token(saved))) {
          await this.credentials.delete('core-node', key(previous))
        }
      } finally {
        this.editingConnections.delete(node.id)
        if (!this.closed) {
          if (current) {
            this.tunnels.sync(current)
            if (connectionChanged && isCoreNode(current)) void this.connectManaged(current)
          }
          this.nodeChanged(node.id)
        }
      }
      return this.describe(this.nodes.get(node.id))
    })
    this.edits = edit.catch(() => {})
    return edit
  }

  remove(id: string): Promise<{ ok: true }> {
    const edit = this.edits.then(async () => {
      const node = this.nodes.get(id)
      this.nodes.delete(id)
      this.tunnels.stop(id)
      this.drop(id)
      if (isCoreNode(node)) await this.credentials.delete('core-node', key(node))
      this.nodeChanged(id)
      return { ok: true } as const
    })
    this.edits = edit.catch(() => {})
    return edit
  }

  async inspect(node: RoutedNode): Promise<NodeInspection> {
    const client = this.client(node)
    if (!this.closed && !this.editingConnections.has(node.id) && node.transport.sshTarget?.manageTunnel) await this.tunnels.ensure(node)
    if (this.editingConnections.has(node.id) || (client && this.clients.get(node.id) !== client)) return this.describe(this.nodes.get(node.id))
    const hello = await client?.connect().catch(() => null)
    if (!hello || !client) {
      if (!this.clients.has(node.id) || this.clients.get(node.id) === client) this.status(node, 'offline')
      return this.describe(this.nodes.get(node.id))
    }

    const compatible = client.compatible
    const activeUrl = client.activeUrl
    const [health, environment, checks] = await Promise.all([
      client.health().catch(() => false),
      compatible ? client.call('system.environment', { refresh: true }).catch(() => null) : null,
      compatible ? client.call('system.nodeHealth', {}).catch(() => null) : null
    ])
    if (this.clients.get(node.id) !== client) return this.describe(this.nodes.get(node.id))
    this.status(node, health && compatible && checks?.pty && environment ? 'online' : 'degraded')
    const commit = checks?.commit ?? hello.commit
    const builtAt = checks?.builtAt ?? hello.builtAt
    return {
      ...this.describe(this.nodes.get(node.id)),
      core: {
        serverVersion: hello.serverVersion, protocolVersion: hello.protocolVersion, features: hello.features, compatible, environment,
        ...(checks ?? { daemon: false, pty: false }),
        rustDaemon: checks?.rustDaemon ?? hello.features?.includes('rust-daemon'),
        ...(commit ? { commit } : {}),
        ...(builtAt ? { builtAt } : {}),
        ...(checks?.daemonSha256 !== undefined ? { daemonSha256: checks.daemonSha256 } : {}),
        ...(checks?.pendingRestart !== undefined ? { pendingRestart: checks.pendingRestart } : {}),
        activeUrl
      }
    }
  }

  target({ nodeId, spaceId }: Scope, connection: Pick<Connection, 'federated'>): RoutedNode | undefined {
    if (!nodeId || nodeId === 'local') return undefined
    if (connection.federated) throw new Rejection('nested-node-federation')
    const node = this.nodes.get(nodeId)
    if (!isCoreNode(node)) throw new Rejection('node-not-core')
    this.admit(node, spaceId ?? DEFAULT_SPACE_ID)
    return node
  }

  private async pairedClient(node: RoutedNode): Promise<CoreNodeClient> {
    const client = this.client(node)
    if (!client) throw new Rejection('node-credential-unavailable')
    if (!client.compatible && node.transport.sshTarget?.manageTunnel) await this.tunnels.ensure(node)
    return client
  }

  readonly preview: RemoteFilePreview = async (input, method, signal, federated) => {
    const node = this.target(input, { federated })
    if (!node) throw new Rejection('node-not-core')
    const client = await this.pairedClient(node)
    return client.preview(input.path, method, signal)
  }

  async onNode<M extends RpcMethod>(node: RoutedNode, method: M, params: unknown, required?: readonly RequiredFeature[]): Promise<RpcResult<M>> {
    const client = await this.pairedClient(node)
    return client.call(method, params, required)
  }

  async onRoute<M extends RpcMethod>(route: FederatedRoute, method: M, params: unknown): Promise<RpcResult<M>> {
    const node = this.nodes.list().find(entry => entry.id === route.nodeId)
    if (!node || !isCoreNode(node)) throw new Rejection('node-offline')
    this.admit(node, route.spaceId)
    if (route.kind === 'conversation' && nativeConversationMethods.has(method)) requireNativeModel(this.routes.conversation(route, false).modelProvider)
    return this.onNode(node, method, params)
  }

  isOffline(route: FederatedRoute): boolean {
    return !this.clients.get(route.nodeId)?.compatible
  }

  conversations(scope: Scope): Conversation[] {
    return this.visible(this.routes.all('conversation'), scope).map(route => this.routes.conversation(route, this.isOffline(route)))
  }

  terminals(scope: Scope): Terminal[] {
    return this.visible(this.routes.all('terminal'), scope).map(route => this.routes.terminal(route, this.isOffline(route)))
  }

  async withConversationRoutes<T>(nodeId: string, saveRoutes: () => Promise<T>): Promise<T> {
    // Remote change notifications can arrive before the RPC identifies the new routes.
    const pending = this.pendingConversationRoutes.get(nodeId) ?? { requests: 0, discoveries: new Map<string, Conversation>() }
    this.pendingConversationRoutes.set(nodeId, pending)
    pending.requests++
    try { return await saveRoutes() } finally {
      if (--pending.requests === 0) {
        this.pendingConversationRoutes.delete(nodeId)
        this.flushDiscoveries(nodeId, pending.discoveries)
      }
    }
  }

  saveConversation(nodeId: string, spaceId: string | undefined, remote: Conversation): Conversation {
    const route = this.routes.remember('conversation', nodeId, spaceId ?? DEFAULT_SPACE_ID, remote)
    const conversation = this.routes.conversation(route, this.isOffline(route))
    this.emit('conversations.changed', { conversation })
    return conversation
  }

  saveTerminal(nodeId: string, spaceId: string | undefined, remote: Terminal): Terminal {
    const route = this.routes.remember('terminal', nodeId, spaceId ?? DEFAULT_SPACE_ID, remote)
    this.emitTerminals()
    return this.routes.terminal(route, this.isOffline(route))
  }

  routeCliStatus(nodeId: string, status: AgentCliStatus, spaceId?: string): AgentCliStatus {
    if (!status.terminalId) return status
    const route = this.routes.remote('terminal', nodeId, status.terminalId)
    return { ...status, terminalId: route && (!spaceId || route.spaceId === spaceId) ? route.id : null }
  }

  async upgradeAllAgentClis(node: RoutedNode, spaceId: string, agents?: AgentKind[]) {
    const result = await this.onNode(node, 'system.upgradeAllAgentClis', { agents })
    if (result.queued.length) {
      const spaces = this.bulkCliSpaces.get(node.id) ?? new Map<AgentKind, string>()
      for (const agent of result.queued) spaces.set(agent, spaceId)
      this.bulkCliSpaces.set(node.id, spaces)
    }
    return result
  }

  forget(route: FederatedRoute): void {
    this.routes.forget(route)
    this.terminalOffsets.delete(route.id)
    this.resetChatWrite(route.id)
    if (route.kind === 'terminal') this.emitTerminals()
    else {
      this.recordConversationDeletion(route.nodeId, route.remoteId)
      this.emit('conversations.deleted', { id: route.id })
    }
  }

  // The Lines a deleted Line spawned on other cores go too, down to the ones they in turn spawned.
  // A peer that is away keeps its Line: this core cannot delete what it cannot reach.
  async deletePeered(ids: readonly string[]): Promise<void> {
    const visited = new Set<string>()
    let parents = new Set(ids)
    while (parents.size) {
      for (const id of parents) visited.add(id)
      const children = this.routes.all('conversation').filter(route => {
        const parentId = peerLineParentId(this.routes.conversation(route, false).origin)
        return parentId !== null && parents.has(parentId)
      })
      parents = new Set()
      for (const route of children) {
        if (visited.has(route.id) || !this.routes.get('conversation', route.id)) continue
        try {
          await this.onRoute(route, 'conversations.delete', { id: route.remoteId })
        } catch (error) {
          console.warn('[conclave-core] peer Line deletion failed', route.nodeId, route.remoteId, error)
          continue
        }
        this.forget(route)
        // A grandchild names the Line as its own core knows it, or as this one mirrors it.
        parents.add(route.id)
        parents.add(route.remoteId)
      }
    }
  }

  async watch(route: FederatedRoute, connection: Connection): Promise<RpcResult<'conversations.watchChat'>> {
    this.observe(connection)
    connection.watching.add(route.id)
    if (this.isOffline(route)) return this.cachedChat(route)
    try {
      const page = await this.onRoute(route, 'conversations.watchChat', { id: route.remoteId })
      this.resetChatWrite(route.id)
      this.routes.saveChat(route.id, page)
      return page
    } catch (error) {
      if (this.isOffline(route)) return this.cachedChat(route)
      connection.watching.delete(route.id)
      throw error
    }
  }

  cachedChat(route: FederatedRoute): RpcResult<'conversations.watchChat'> {
    return { ...this.chat(route), before: null }
  }

  unwatch(route: FederatedRoute, connection: Connection): void {
    connection.watching.delete(route.id)
    if (!this.isOffline(route) && ![...this.connections()].some(each => each.watching.has(route.id))) {
      void this.onRoute(route, 'conversations.unwatchChat', { id: route.remoteId }).catch(() => {})
    }
  }

  async attach(route: FederatedRoute, params: RpcParsedParams<'sessions.attach'>, connection: Connection) {
    this.observe(connection)
    connection.attached.add(route.id)
    const empty = { buffer: '', bufferStart: 0, endOffset: 0, exited: false }
    if (this.isOffline(route)) return empty
    try {
      const attached = await this.onRoute(route, 'sessions.attach', { ...params, sessionId: this.routes.remoteSessionId(route) })
      this.terminalOffsets.set(route.id, Math.max(this.terminalOffsets.get(route.id) ?? 0, attached.endOffset))
      return attached
    } catch (error) {
      if (this.isOffline(route)) return empty
      connection.attached.delete(route.id)
      throw error
    }
  }

  detach(route: FederatedRoute, connection: Connection): void {
    connection.attached.delete(route.id)
    if (!this.isOffline(route) && ![...this.connections()].some(each => each.attached.has(route.id))) {
      void this.onRoute(route, 'sessions.detach', { sessionId: this.routes.remoteSessionId(route) }).catch(() => {})
      this.terminalOffsets.delete(route.id)
    }
  }

  private observe(connection: Connection): void {
    if (this.observedConnections.has(connection)) return
    this.observedConnections.add(connection)
    connection.onClose(() => {
      for (const id of connection.watching) {
        const route = this.routes.get('conversation', id)
        if (route) this.unwatch(route, connection)
      }
      for (const id of connection.attached) {
        const route = this.routes.get('terminal', id)
        if (route) this.detach(route, connection)
      }
    })
  }

  close(): void {
    this.closed = true
    clearInterval(this.reconnect)
    this.tunnels.stopAll()
    for (const id of this.clients.keys()) this.drop(id)
    for (const [id, { page }] of this.chatWrites) {
      this.routes.saveChat(id, page)
      this.resetChatWrite(id)
    }
  }

  emitTerminals(): void {
    this.emit('terminals.changed', { terminals: [...this.nativeTerminals(), ...this.terminals({})] })
  }

  private admit(node: Node, spaceId: string): void {
    if (node.allowedSpaces !== null && !node.allowedSpaces.includes(spaceId)) throw new Rejection('node-not-in-space')
  }

  private visible(routes: FederatedRoute[], scope: Scope): FederatedRoute[] {
    const nodes = new Map(this.nodes.list().filter(isCoreNode).map(node => [node.id, node]))
    return routes.filter(route => {
      if ((scope.spaceId && route.spaceId !== scope.spaceId) || (scope.nodeId && route.nodeId !== scope.nodeId)) return false
      const node = nodes.get(route.nodeId)
      return !node || node.allowedSpaces === null || node.allowedSpaces.includes(route.spaceId)
    })
  }

  private refresh(): void {
    for (const node of this.nodes.list().filter(isCoreNode)) {
      if (this.editingConnections.has(node.id)) continue
      void this.tunnels.refresh(node)
      this.clients.get(node.id)?.heartbeat()
      void this.connectManaged(node)
    }
  }

  private async connectManaged(node: RoutedNode): Promise<void> {
    const client = this.client(node)
    if (!client) return
    if (!client.compatible && node.transport.sshTarget?.manageTunnel) await this.tunnels.ensure(node)
    if (this.clients.get(node.id) !== client) return
    await client.connect().catch(() => {
      if (this.clients.get(node.id) === client) this.status(node, 'offline')
    })
  }

  private status(node: Node, status: Node['status'], connectionChanged = false): void {
    if (this.closed || this.editingConnections.has(node.id)) return
    const current = this.nodes.list().find(entry => entry.id === node.id)
    if (!current || JSON.stringify(current.transport) !== JSON.stringify(node.transport)) return
    if (current.status !== status) this.setStatus(current, status)
    else if (!connectionChanged) return
    this.nodeChanged(node.id)
  }

  private client(node: RoutedNode): CoreNodeClient | undefined {
    if (this.closed || this.editingConnections.has(node.id)) return undefined
    const token = this.token(node)
    if (!token) return undefined
    const existing = this.clients.get(node.id)
    if (existing) return existing
    const client = new CoreNodeClient(coreUrls(node), token, online => {
      if (this.clients.get(node.id) !== client) return
      this.status(node, online ? (client.compatible ? 'online' : 'degraded') : 'offline', true)
      if (online && client.compatible) void this.reconcile(node, client)
      else this.pushOffline(node.id)
    }, (method, params) => {
      if (this.clients.get(node.id) === client) this.receive(node.id, method, params)
    })
    this.clients.set(node.id, client)
    return client
  }

  private drop(id: string): void {
    const client = this.clients.get(id)
    this.clients.delete(id)
    this.bulkCliSpaces.delete(id)
    this.remoteTerminals.delete(id)
    this.conversationReconciles.delete(id)
    this.pendingConversationRoutes.get(id)?.discoveries.clear()
    client?.close()
    this.pushOffline(id)
  }

  private pushOffline(nodeId: string): void {
    for (const conversation of this.conversations({ nodeId })) {
      this.emit('conversations.changed', { conversation })
    }
    this.emitTerminals()
  }

  private emit<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>, watching?: string, attached?: string): void {
    for (const connection of this.connections()) {
      if (connection.federated || (watching && !connection.watching.has(watching)) || (attached && !connection.attached.has(attached))) continue
      connection.notify(name, params)
    }
  }

  private async reconcile(node: RoutedNode, client: CoreNodeClient): Promise<void> {
    const knownTerminals = this.visible(this.routes.all('terminal'), { nodeId: node.id })
    const changedIds = new Set<string>()
    this.conversationReconciles.set(node.id, changedIds)
    const [conversations, terminals] = await Promise.all([
      client.call('conversations.list', {}).catch(() => null),
      client.call('terminals.list', {}).catch(() => null)
    ])
    if (this.conversationReconciles.get(node.id) !== changedIds) return
    this.conversationReconciles.delete(node.id)
    if (this.clients.get(node.id) !== client || !client.compatible) return
    if (terminals) this.syncTerminals(node.id, terminals, knownTerminals)
    const byId = new Map(conversations?.map(conversation => [conversation.id, conversation]))
    const knownConversations = this.routes.all('conversation').filter(route => route.nodeId === node.id)
    for (const route of this.visible(knownConversations, { nodeId: node.id })) {
      const fresh = changedIds.has(route.remoteId) ? undefined : byId.get(route.remoteId)
      if (fresh) this.saveConversation(node.id, route.spaceId, fresh)
      if ([...this.connections()].some(connection => connection.watching.has(route.id))) {
        void client.call('conversations.watchChat', { id: route.remoteId }).then(page => {
          if (this.clients.get(node.id) !== client || !client.compatible) return
          this.resetChatWrite(route.id)
          this.routes.saveChat(route.id, page)
          this.emit('conversations.chatReplay', { conversationId: route.id, ...page }, route.id)
        }).catch(() => {})
      }
    }
    const autoSpace = discoverySpace(this.nodes.get(node.id))
    if (autoSpace !== null) {
      const existingRemoteIds = new Set(knownConversations.map(route => route.remoteId))
      for (const remote of byId.values()) {
        if (!existingRemoteIds.has(remote.id) && !changedIds.has(remote.id)) this.discoverConversation(node.id, autoSpace, remote)
      }
    }
    for (const route of this.visible(this.routes.all('terminal'), { nodeId: node.id })) {
      if (![...this.connections()].some(connection => connection.attached.has(route.id))) continue
      const fromOffset = this.terminalOffsets.get(route.id)
      const queued: TerminalChunk[] = []
      this.terminalReplays.set(route.id, queued)
      void client.call('sessions.attach', { sessionId: this.routes.remoteSessionId(route), fromOffset }).then(attached => {
        if (this.clients.get(node.id) === client && client.compatible) this.terminalData(route.id, attached.buffer, attached.bufferStart)
      }).catch(() => {}).finally(() => {
        if (this.terminalReplays.get(route.id) !== queued) return
        this.terminalReplays.delete(route.id)
        for (const chunk of queued) this.terminalData(route.id, chunk.data, chunk.offset)
      })
    }
  }

  private discoverConversation(nodeId: string, spaceId: string | null, remote: Conversation): void {
    const pending = this.pendingConversationRoutes.get(nodeId)?.discoveries
    if (spaceId === null || remote.archivedAt != null || remote.deletion || !canReuseConversation(remote)) pending?.delete(remote.id)
    else if (pending) pending.set(remote.id, remote)
    else this.saveConversation(nodeId, spaceId, remote)
  }

  private flushDiscoveries(nodeId: string, discoveries: Map<string, Conversation>): void {
    if (!discoveries.size || !this.clients.get(nodeId)?.compatible) return
    const autoSpace = discoverySpace(this.nodes.get(nodeId))
    if (autoSpace === null) return
    for (const remote of discoveries.values()) {
      if (!this.routes.remote('conversation', nodeId, remote.id)) this.saveConversation(nodeId, autoSpace, remote)
    }
  }

  private recordConversationDeletion(nodeId: string, remoteId: string): void {
    this.conversationReconciles.get(nodeId)?.add(remoteId)
    this.pendingConversationRoutes.get(nodeId)?.discoveries.delete(remoteId)
  }

  private syncTerminals(nodeId: string, terminals: Terminal[], known = this.visible(this.routes.all('terminal'), { nodeId })): void {
    this.remoteTerminals.set(nodeId, terminals)
    const byId = new Map(terminals.map(terminal => [terminal.id, terminal]))
    for (const route of known) {
      if (!this.routes.get('terminal', route.id)) continue
      const fresh = byId.get(route.remoteId)
      if (fresh) this.routes.remember('terminal', nodeId, route.spaceId, fresh)
      else {
        this.routes.forget(route)
        this.terminalOffsets.delete(route.id)
      }
    }
    this.emitTerminals()
  }

  private receive(nodeId: string, method: string, params: unknown): void {
    if (method === 'conversations.chatCatalogChanged') {
      const changed = rpcNotifications[method].safeParse(params)
      if (changed.success && !changed.data.nodeId) this.emit(method, { ...changed.data, nodeId })
    }
    if (method === 'git.changed') {
      const changed = rpcNotifications[method].safeParse(params)
      if (changed.success && !changed.data.nodeId) this.emit(method, { nodeId })
    }
    if (method === 'system.environmentChanged') {
      const changed = rpcNotifications[method].safeParse(params)
      if (changed.success && !changed.data.nodeId) this.emit(method, { environment: changed.data.environment, nodeId })
    }
    if (method === 'system.agentCliChanged') {
      const changed = rpcNotifications[method].safeParse(params)
      if (!changed.success || changed.data.nodeId) return
      const { status } = changed.data
      const spaces = this.bulkCliSpaces.get(nodeId)
      const spaceId = spaces?.get(status.agent)
      if (spaceId && ((status.phase === 'running' && status.terminalId) || status.phase === 'error' || status.phase === 'unchanged' || status.phase === 'cancelled')) {
        spaces?.delete(status.agent)
        if (spaces?.size === 0) this.bulkCliSpaces.delete(nodeId)
        // Batch upgrades have no terminal in the RPC reply. The peer publishes its inventory before the running status.
        const terminal = status.phase === 'running' && status.terminalId && this.remoteTerminals.get(nodeId)?.find(each => each.id === status.terminalId)
        const node = this.nodes.get(nodeId)
        if (terminal && (node.allowedSpaces === null || node.allowedSpaces.includes(spaceId)) && !this.routes.remote('terminal', nodeId, terminal.id)) {
          this.saveTerminal(nodeId, spaceId, terminal)
        }
      }
      this.emit(method, { status: this.routeCliStatus(nodeId, status), nodeId })
    }
    if (method === 'conversations.changed') {
      const changed = rpcNotifications['conversations.changed'].safeParse(params)
      if (!changed.success) return
      const { conversation } = changed.data
      this.conversationReconciles.get(nodeId)?.add(conversation.id)
      const existing = this.routes.remote('conversation', nodeId, conversation.id)
      if (existing) this.saveConversation(nodeId, existing.spaceId, conversation)
      else this.discoverConversation(nodeId, discoverySpace(this.nodes.get(nodeId)), conversation)
    }
    if (method === 'conversations.deleted') {
      const deleted = rpcNotifications['conversations.deleted'].safeParse(params)
      if (!deleted.success) return
      const existing = this.routes.remote('conversation', nodeId, deleted.data.id)
      if (existing) this.forget(existing)
      else this.recordConversationDeletion(nodeId, deleted.data.id)
    }
    if (method === 'conversations.chatItems' || method === 'conversations.chatDelta') this.chatEvent(nodeId, method, params)
    if (method === 'terminals.changed') {
      const changed = rpcNotifications['terminals.changed'].safeParse(params)
      if (changed.success) this.syncTerminals(nodeId, changed.data.terminals)
    }
    if (method === 'sessions.data') {
      const data = rpcNotifications['sessions.data'].safeParse(params)
      if (!data.success) return
      const route = this.routes.terminalSession(nodeId, data.data.sessionId)
      if (!route) return
      const queued = this.terminalReplays.get(route.id)
      if (queued) queued.push(data.data)
      else this.terminalData(route.id, data.data.data, data.data.offset)
    }
    if (method === 'sessions.exit') {
      const exit = rpcNotifications['sessions.exit'].safeParse(params)
      if (!exit.success) return
      const route = this.routes.terminalSession(nodeId, exit.data.sessionId)
      if (route) this.emit(method, { sessionId: route.id, exitCode: exit.data.exitCode }, undefined, route.id)
    }
  }

  private terminalData(id: string, data: string, offset: number): void {
    const end = offset + data.length
    const start = Math.max(offset, this.terminalOffsets.get(id) ?? offset)
    if (end <= start) return
    this.terminalOffsets.set(id, end)
    this.emit('sessions.data', { sessionId: id, data: data.slice(start - offset), offset: start }, undefined, id)
  }

  private chat(route: FederatedRoute): RpcResult<'conversations.watchChat'> {
    return this.chatWrites.get(route.id)?.page ?? this.routes.chat(route)
  }

  private resetChatWrite(id: string): void {
    clearTimeout(this.chatWrites.get(id)?.timer)
    this.chatWrites.delete(id)
  }

  private chatEvent(nodeId: string, method: 'conversations.chatItems' | 'conversations.chatDelta', params: unknown): void {
    if (method === 'conversations.chatItems') {
      const items = rpcNotifications[method].safeParse(params)
      if (!items.success) return
      const route = this.routes.remote('conversation', nodeId, items.data.conversationId)
      if (!route) return
      const page = this.chat(route)
      const itemKey = (item: ChatItem) => JSON.stringify([item.stageId, item.id])
      const merged = new Map(page.items.map(item => [itemKey(item), item]))
      for (const item of items.data.items) {
        const key = itemKey(item)
        if ((merged.get(key)?.revision ?? -1) <= item.revision) merged.set(key, item)
      }
      page.items = [...merged.values()]
      this.emit(method, { ...items.data, conversationId: route.id }, route.id)
      this.queueChat(route.id, page)
    } else {
      const delta = rpcNotifications[method].safeParse(params)
      if (!delta.success) return
      const route = this.routes.remote('conversation', nodeId, delta.data.conversationId)
      if (!route) return
      const page = this.chat(route)
      const { itemId, stageId, append } = delta.data
      page.items = page.items.map(item => item.id === itemId && (!stageId || item.stageId === stageId) &&
        (item.kind === 'assistant' || item.kind === 'reasoning') ? { ...item, text: item.text + append } : item)
      this.emit(method, { ...delta.data, conversationId: route.id }, route.id)
      this.queueChat(route.id, page)
    }
  }

  private queueChat(id: string, page: RpcResult<'conversations.watchChat'>): void {
    const queued = this.chatWrites.get(id)
    if (queued) queued.page = page
    else {
      const timer = setTimeout(() => {
        const pending = this.chatWrites.get(id)
        if (pending) this.routes.saveChat(id, pending.page)
        this.resetChatWrite(id)
      }, 200)
      timer.unref()
      this.chatWrites.set(id, { page, timer })
    }
  }
}
