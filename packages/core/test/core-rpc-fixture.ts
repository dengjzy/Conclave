import { randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { request, type Server } from 'node:http'
import { Socket } from 'node:net'
import path from 'node:path'
import { expect } from 'vitest'
import { WebSocket } from 'ws'
import { RpcFrame, rpcSchemas, type RpcMethod, type RpcNotificationName, type RpcNotificationParams, type RpcParams } from '@conclave/protocol'
import { AgentCliMaintenance } from '../src/agent-cli-maintenance'
import { AgentRunStore } from '../src/agent-run-store'
import { AttachmentStore } from '../src/attachment-store'
import { AttachmentUploads } from '../src/attachment-uploads'
import { AwakeConfigStore } from '../src/awake-config'
import { ChatCommandStore } from '../src/chat-commands'
import { ChatSettingsStore } from '../src/chat-settings'
import { ChatTurnStore } from '../src/chat-turn-store'
import { ComputerAwakeService } from '../src/computer-awake-service'
import { ConversationService } from '../src/conversation-service'
import { ConversationStore } from '../src/conversation-store'
import { CoreDatabase } from '../src/core-database'
import { CoreNodeFederation } from '../src/core-node-federation'
import { CredentialStore } from '../src/credential-store'
import { EnvironmentService } from '../src/environment-check'
import { fakeChatDaemon } from '../src/fake-chat-agent'
import { FederatedRoutes } from '../src/federated-routes'
import { GitFavoriteStore } from '../src/git-favorite-store'
import { NodeRegistry } from '../src/node-registry'
import { SpaceStore } from '../src/space-store'
import { ProjectRegistry } from '../src/project-registry'
import { createRpcHandlers } from '../src/rpc-handlers'
import { createRpcServer, type Connection } from '../src/rpc-server'
import { ScheduleService } from '../src/schedule-service'
import { SessionImports } from '../src/session-imports'
import { TerminalCommandStore } from '../src/terminal-commands'
import { TerminalService } from '../src/terminal-service'
import { UsageLimitResumes } from '../src/usage-limit-resume'
import { UsageService } from '../src/usage-service'
import { WireLog } from '../src/wire-log'
import { WorktreeService } from '../src/worktree-service'

export const coreFixtureToken = randomUUID()

// A pair of streams lets Node parse the HTTP request and response without binding a listener.
class MemorySocket extends Socket {
  peer?: MemorySocket

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.peer?.push(chunk)
    done()
  }

  override _writev(chunks: { chunk: Buffer; encoding: BufferEncoding }[], done: () => void): void {
    for (const { chunk } of chunks) this.peer?.push(chunk)
    done()
  }

  override _final(done: () => void): void {
    this.peer?.push(null)
    done()
  }
}

export function memoryConnection(server: Server): Socket {
  const client = new MemorySocket()
  const peer = new MemorySocket()
  client.peer = peer
  peer.peer = client
  client.once('close', () => peer.destroy())
  peer.once('close', () => client.destroy())
  server.emit('connection', peer)
  return client
}

export async function post(server: Server, body: string, bearer?: string) {
  const client = memoryConnection(server)
  try {
    return await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const outgoing = request({
        host: 'localhost',
        path: '/api/lines',
        method: 'POST',
        createConnection: () => client,
        headers: { Connection: 'close', 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }
      }, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => { body += chunk })
        response.once('end', () => resolve({ status: response.statusCode, body }))
        response.once('error', reject)
      })
      outgoing.once('error', reject)
      outgoing.end(body)
    })
  } finally {
    client.destroy()
  }
}

async function rpcFrame(server: Server, method: string, params: unknown) {
  const socket = new WebSocket(`ws://localhost/?token=${coreFixtureToken}`, { createConnection: () => memoryConnection(server) })
  try {
    await once(socket, 'open')
    const messages = on(socket, 'message', { close: ['close'] })
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
    for await (const [bytes] of messages) {
      const frame = RpcFrame.parse(JSON.parse(String(bytes)))
      if ('id' in frame) return frame
    }
    throw new Error(`Core disconnected before responding to ${method}`)
  } finally {
    socket.terminate()
  }
}

async function callRpc<M extends RpcMethod>(server: Server, method: M, params: RpcParams<M>) {
  const frame = await rpcFrame(server, method, params)
  if (!('result' in frame) || frame.id !== 1) throw new Error(`Unexpected RPC response: ${JSON.stringify(frame)}`)
  return rpcSchemas[method].result.parse(frame.result)
}

export type CoreFixtureServices = { store: ConversationStore; conversations: ConversationService; home: string }

export function openCore(home: string, { usage = new UsageService({}, () => {}), federate = false, worktreeIsolation = false, imports, agentCliMaintenance = false }: {
  usage?: UsageService
  federate?: boolean
  worktreeIsolation?: boolean
  agentCliMaintenance?: boolean
  imports?: (services: CoreFixtureServices) => SessionImports
} = {}) {
  const file = path.join(home, 'conclave.db')
  const sessions = path.join(home, 'sessions')
  const daemon = fakeChatDaemon()
  const database = new CoreDatabase(file)
  const store = new ConversationStore(file)
  const projects = new ProjectRegistry(file)
  const attachments = new AttachmentStore(path.join(home, 'attachments'))
  let connections: Iterable<Connection> = []
  const broadcast = <N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>) => {
    for (const connection of connections) connection.notify(name, params)
  }
  const conversations = new ConversationService(store, daemon, sessions, event => {
    if (event.type === 'changed') broadcast('conversations.changed', { conversation: event.conversation })
    if (event.type === 'deleted') broadcast('conversations.deleted', { id: event.id })
    if (event.type === 'chatItems') turns.observe(event.conversationId, event.items)
  }, projects, attachments, null, worktreeIsolation ? path.join(home, 'worktrees') : null)
  daemon.deliver = (event) => {
    if (event.event === 'data') conversations.handleData(event)
    else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
    else conversations.handleStderr(event.sessionId, event.data)
  }
  const sessionImports = imports?.({ store, conversations, home })

  const gitFavorites = new GitFavoriteStore(file)
  const terminals = new TerminalService(file, daemon, () => {})
  const worktrees = new WorktreeService(path.join(home, 'worktrees'), { list: () => [] }, () => {})
  const awake = new ComputerAwakeService(daemon, new AwakeConfigStore(path.join(home, 'awake.json')), () => {})
  const terminalCommands = new TerminalCommandStore(file, () => {})
  const chatSettings = new ChatSettingsStore(path.join(home, 'chat-settings.json'), () => {})
  const schedules = new ScheduleService(file, {
    conversations, usage, mode: () => chatSettings.current().unattendedMode, emit: () => {}, limitChanged: () => {}
  })
  const limits = new UsageLimitResumes(schedules, conversations, usage, () => {})
  const runs = new AgentRunStore(file)
  const turns = new ChatTurnStore(file, {
    facts: (id, stageId) => conversations.stageFacts(id, stageId),
    stages: () => conversations.chatStageRefs(),
    items: (id, stageId) => conversations.stageChatItems(id, stageId)
  })
  const environment = new EnvironmentService({ pathEnv: '', platform: process.platform, signedIn: {} })
  const chatCommands = new ChatCommandStore(file, () => {})
  const wire = new WireLog(sessions, () => {})
  const db = database.database()
  const nodes = new NodeRegistry(db)
  const spaces = new SpaceStore(db, nodes)
  conversations.setWorkbenches(spaces)
  const topology = { db, nodes, spaces, worktreeInUse: () => false, changed: () => {} }
  const federation = federate ? new CoreNodeFederation(
    nodes, new FederatedRoutes(db), new CredentialStore(path.join(home, 'credentials.json')),
    () => {}, (node, status) => nodes.setConnectionStatus(node, status), () => connections, () => terminals.list()
  ) : undefined
  const maintenance = agentCliMaintenance ? new AgentCliMaintenance(file, {
    daemon, environment, terminals, changed: status => broadcast('system.agentCliChanged', { status }), invalidate: () => {}
  }) : undefined
  const handlers = createRpcHandlers(conversations, projects, gitFavorites, daemon, usage, {
    store: attachments, uploads: new AttachmentUploads(attachments)
  }, terminals, worktrees, awake, terminalCommands, limits, runs, turns, chatSettings, environment, schedules, chatCommands, wire,
  undefined, undefined, undefined, undefined, undefined, undefined, sessionImports, undefined, maintenance, undefined,
  undefined, undefined, topology, federation, home)
  const { httpServer, wss, connections: clients } = createRpcServer({ port: 0, token: coreFixtureToken, handlers })
  connections = clients
  return {
    daemon, conversations, federation, broadcast, http: httpServer, file, db,
    frame: (method: string, params: unknown) => rpcFrame(httpServer, method, params),
    rpc: <M extends RpcMethod>(method: M, params: RpcParams<M>) => callRpc(httpServer, method, params),
    async close() {
      federation?.close()
      maintenance?.close()
      conversations.closeInitialMessages()
      for (const [id, session] of daemon.sessions) if (session.exitCode === null) daemon.exit(id, 0)
      await expect.poll(() => conversations.listAll().every((line) => !line.starting)).toBe(true)
      for (const socket of wss.clients) socket.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
      await schedules.stop()
      for (const resource of [chatCommands, turns, runs, terminalCommands, terminals, gitFavorites, projects, store, database]) {
        resource.close()
      }
    }
  }
}
