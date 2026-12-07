import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request, type Server } from 'node:http'
import { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { parse as parseYaml } from 'yaml'
import {
  LineEntryResult, LineExitPayload, PROCESS_OWNER_ENV, PROTOCOL_VERSION, RpcFrame, processOwner, rpcSchemas,
  type ConversationMessage, type LineEntryRequest, type RpcMethod, type RpcParams
} from '@conclave/protocol'
import { AgentRunStore } from './agent-run-store'
import { AttachmentStore } from './attachment-store'
import { AttachmentUploads } from './attachment-uploads'
import { AwakeConfigStore } from './awake-config'
import { ChatCommandStore } from './chat-commands'
import { ChatSettingsStore } from './chat-settings'
import { ChatTurnStore } from './chat-turn-store'
import { ComputerAwakeService } from './computer-awake-service'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { CoreDatabase } from './core-database'
import { EnvironmentService } from './environment-check'
import { fakeChatDaemon } from './fake-chat-agent'
import { GitFavoriteStore } from './git-favorite-store'
import { loadExitActions, runLineExit, scanLineInbox } from './line-bridge'
import { syncLineIndex } from './line-index'
import { ProjectRegistry } from './project-registry'
import { createRpcHandlers } from './rpc-handlers'
import { createRpcServer } from './rpc-server'
import { ScheduleService } from './schedule-service'
import { TerminalCommandStore } from './terminal-commands'
import { TerminalService } from './terminal-service'
import { UsageLimitResumes } from './usage-limit-resume'
import { UsageService } from './usage-service'
import { WireLog } from './wire-log'
import { WorktreeService } from './worktree-service'

const token = randomUUID()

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

function memoryConnection(server: Server): MemorySocket {
  const client = new MemorySocket()
  const peer = new MemorySocket()
  client.peer = peer
  peer.peer = client
  client.once('close', () => peer.destroy())
  peer.once('close', () => client.destroy())
  server.emit('connection', peer)
  return client
}

async function post(server: Server, body: string, bearer?: string) {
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

async function callRpc<M extends RpcMethod>(server: Server, method: M, params: RpcParams<M>) {
  const socket = new WebSocket(`ws://localhost/?token=${token}`, { createConnection: () => memoryConnection(server) })
  try {
    await once(socket, 'open')
    const response = once(socket, 'message')
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
    const [bytes] = await response
    const frame = RpcFrame.parse(JSON.parse(String(bytes)))
    if (!('result' in frame) || frame.id !== 1) throw new Error(`Unexpected RPC response: ${String(bytes)}`)
    return rpcSchemas[method].result.parse(frame.result)
  } finally {
    socket.terminate()
  }
}

function openCore(home: string) {
  const file = path.join(home, 'conclave.db')
  const sessions = path.join(home, 'sessions')
  const daemon = fakeChatDaemon()
  const database = new CoreDatabase(file)
  const store = new ConversationStore(file)
  const projects = new ProjectRegistry(file)
  const attachments = new AttachmentStore(path.join(home, 'attachments'))
  const conversations = new ConversationService(store, daemon, sessions, () => {}, projects, attachments)
  daemon.deliver = (event) => {
    if (event.event === 'data') conversations.handleData(event)
    else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
    else conversations.handleStderr(event.sessionId, event.data)
  }

  const gitFavorites = new GitFavoriteStore(file)
  const usage = new UsageService({}, () => {})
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
  const handlers = createRpcHandlers(conversations, projects, gitFavorites, daemon, usage, {
    store: attachments, uploads: new AttachmentUploads(attachments)
  }, terminals, worktrees, awake, terminalCommands, limits, runs, turns, chatSettings, environment, schedules, chatCommands, wire,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, home)
  const { httpServer, wss } = createRpcServer({ port: 0, token, handlers })
  return {
    daemon, conversations, http: httpServer,
    rpc: <M extends RpcMethod>(method: M, params: RpcParams<M>) => callRpc(httpServer, method, params),
    async close() {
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

describe('line bridge', () => {
  let root: string
  let home: string
  let workspace: string
  let core: ReturnType<typeof openCore>

  const entry = (options: Partial<LineEntryRequest> = {}): LineEntryRequest => ({ dir: workspace, agent: 'claude', ...options })
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' }).trim()

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-line-bridge-')))
    home = path.join(root, 'home')
    workspace = path.join(root, 'workspace')
    mkdirSync(path.join(home, 'attachments'), { recursive: true })
    mkdirSync(workspace)
    core = openCore(home)
  })

  afterEach(async () => {
    try { await core.close() }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('writes a thin index of verbatim asks and links to complete work records', async () => {
    const origin = { source: 'bridge://fixture', externalId: 'fixture:1' }
    const { conversation } = await core.rpc('lines.create', entry({ title: 'Thin index', origin }))
    const ask = 'Check the workspace.\n\n  Keep the indentation.  '
    const work = `Checked the workspace.\n\n${'Full implementation detail lives here. '.repeat(100)}\nFinal line.`
    const stageId = randomUUID()
    const message = (sequence: number, role: ConversationMessage['role'], text: string, complete = true): ConversationMessage => ({
      sequence, role, text, complete, conversationId: conversation.id, stageId, agent: 'claude',
      eventKey: String(sequence), createdAt: 1796650000000 + sequence
    })
    const snapshot = await syncLineIndex(conversation, [
      message(1, 'user', ask),
      message(2, 'assistant', work),
      message(3, 'user', 'Check the second change.'),
      message(4, 'assistant', 'Streaming incomplete work.', false)
    ], 'main', { models: new Map([[stageId, 'fixture-model']]) })

    expect(snapshot.workCount).toBe(1)
    expect(snapshot.indexPath).toBe(path.join(workspace, '.conclave', 'lines', `${snapshot.slug}.md`))
    expect(readFileSync(snapshot.indexPath, 'utf8')).toBe(snapshot.content)
    expect(parseYaml(snapshot.content.split('---\n')[1] ?? '')).toMatchObject({
      id: conversation.id, title: 'Thin index', node: 'local', branch: 'main', origin
    })
    expect(snapshot.content).toContain(ask)
    expect(snapshot.content).toContain('Check the second change.')
    expect(snapshot.content).toContain(`../works/${snapshot.slug}/work-1.md`)
    expect(snapshot.content).toContain('Checked the workspace.')
    expect(snapshot.content).not.toContain('Streaming incomplete work.')
    expect(snapshot.content.length).toBeLessThan(work.length / 3)
    const full = readFileSync(path.join(snapshot.worksDir, 'work-1.md'), 'utf8')
    expect(full).toContain(work)
    expect(parseYaml(full.split('---\n')[1] ?? '')).toMatchObject({
      agent: 'claude', model: 'fixture-model', timestamp: 1796650000002
    })

    const missing = path.join(root, 'missing-workspace')
    const unavailable = await syncLineIndex({ ...conversation, workspacePath: missing }, [])
    expect(unavailable.content).toContain(conversation.id)
    expect(() => readFileSync(unavailable.indexPath)).toThrow()
  })

  it('authenticates POST /api/lines, deduplicates concurrent intake and preserves an unsent draft on restart', async () => {
    const entryFile = '.conclave/inbox/entry.md'
    mkdirSync(path.dirname(path.join(workspace, entryFile)), { recursive: true })
    writeFileSync(path.join(workspace, entryFile), '# Workspace details\n')
    const origin = { source: 'bridge://fixture', externalId: 'fixture:2', url: 'https://example.test/intake/2' }
    const input = entry({ title: 'Intake line', entryFile, origin, autoStart: false, nodeId: 'local', permissionMode: 'ask' })
    const body = JSON.stringify(input)
    expect((await post(core.http, body)).status).toBe(401)
    expect((await post(core.http, body, 'invalid')).status).toBe(401)
    expect((await post(core.http, '{', token)).status).toBe(400)
    expect((await post(core.http, JSON.stringify({ dir: '' }), token)).status).toBe(400)
    expect(core.conversations.listAll()).toEqual([])

    const responses = await Promise.all([post(core.http, body, token), post(core.http, body, token)])
    const created = responses.find((response) => response.status === 201)
    const duplicate = responses.find((response) => response.status === 200)
    expect(created).toBeDefined()
    expect(duplicate).toBeDefined()
    const { conversation, deduplicated } = LineEntryResult.parse(JSON.parse(created?.body ?? ''))
    expect(deduplicated).toBe(false)
    expect(conversation).toMatchObject({
      title: 'Intake line', workspacePath: workspace, projectPaths: [workspace], origin, sessionId: null, draftText: entryFile
    })
    expect(conversation.initialMessage).toBeUndefined()
    expect(LineEntryResult.parse(JSON.parse(duplicate?.body ?? ''))).toMatchObject({ conversation: { id: conversation.id }, deduplicated: true })
    expect(core.daemon.spawns).toHaveLength(0)
    expect(core.conversations.listAll()).toHaveLength(1)

    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({ origin, draftText: entryFile })
    expect(await core.rpc('lines.create', input)).toMatchObject({ conversation: { id: conversation.id }, deduplicated: true })
    const archived = await core.rpc('conversations.setArchived', { id: conversation.id, archived: true })
    expect(archived.archivedAt).toBeTypeOf('number')
    const replacement = await core.rpc('lines.create', input)
    expect(replacement.deduplicated).toBe(false)
    expect(replacement.conversation.id).not.toBe(conversation.id)
  })

  it('submits a plain entry file and hands off only the index path and the user note', async () => {
    const entryFile = '.conclave/inbox/auto.md'
    mkdirSync(path.dirname(path.join(workspace, entryFile)), { recursive: true })
    writeFileSync(path.join(workspace, entryFile), 'The launcher does not read this into the prompt.')
    const { conversation } = await core.rpc('lines.create', entry({ entryFile, autoStart: true }))
    expect(conversation.initialMessage?.text).toBe(entryFile)
    await expect.poll(() => core.conversations.messages(conversation.id).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: entryFile },
      { role: 'assistant', text: `echo: ${entryFile}` }
    ])
    const workPath = path.join(workspace, '.conclave', 'works', conversation.id, 'work-1.md')
    await expect.poll(() => existsSync(workPath) && readFileSync(workPath, 'utf8')).toContain(`echo: ${entryFile}`)
    const snapshot = await core.rpc('lines.index', { id: conversation.id })
    expect(snapshot.workCount).toBe(1)
    expect(readFileSync(snapshot.indexPath, 'utf8')).toContain(entryFile)
    expect(readFileSync(path.join(snapshot.worksDir, 'work-1.md'), 'utf8')).toContain(`echo: ${entryFile}`)

    const note = 'Continue the workspace check.'
    const fresh = await core.rpc('conversations.handoff', {
      id: conversation.id, agent: 'claude', projectPaths: [workspace], note, stopRunning: false
    })
    expect(fresh.id).not.toBe(conversation.id)
    expect(fresh.initialMessage?.text).toBe(`${snapshot.indexPath}\n\n${note}`)
    await expect.poll(() => core.conversations.messages(fresh.id).find((message) => message.role === 'user')?.text)
      .toBe(`${snapshot.indexPath}\n\n${note}`)
  })

  it('registers file drops as drafts with stable origins', async () => {
    const inbox = path.join(workspace, '.conclave', 'inbox')
    mkdirSync(inbox, { recursive: true })
    writeFileSync(path.join(inbox, 'dropped.md'), '---\ntitle: Dropped entry\norigin: bridge://drop\nagent: claude\n---\n\nWork details.\n')
    writeFileSync(path.join(inbox, 'ignored.txt'), 'Not an entry.')
    const entries = await scanLineInbox(workspace)
    expect(entries).toHaveLength(1)
    const [request] = entries
    if (!request) throw new Error('Expected one inbox entry')
    expect(request).toMatchObject({
      title: 'Dropped entry', entryFile: '.conclave/inbox/dropped.md', dir: workspace,
      origin: { source: 'bridge://drop', externalId: expect.any(String) }, agent: 'claude', autoStart: false
    })
    expect(await scanLineInbox(workspace)).toEqual(entries)
    const { conversation } = await core.rpc('lines.create', request)
    expect(conversation).toMatchObject({ sessionId: null, draftText: request.entryFile, origin: request.origin })
    expect(await core.rpc('lines.create', request)).toMatchObject({ deduplicated: true, conversation: { id: conversation.id } })
  })

  it('loads exits and passes Git state and artifact paths to an argv-only child', async () => {
    expect(await loadExitActions(home)).toEqual([])
    const config = path.join(home, 'exits.json')
    writeFileSync(config, '{')
    expect(await loadExitActions(home)).toEqual([])
    writeFileSync(config, JSON.stringify({ actions: [{ kind: 'command', id: 'invalid', label: 'Invalid', command: [] }] }))
    expect(await loadExitActions(home)).toEqual([])

    const script = path.join(home, 'bridge callback.mjs')
    writeFileSync(script, `let payload = '';
for await (const chunk of process.stdin) payload += chunk;
process.stdout.write(JSON.stringify({ payload: JSON.parse(payload), arg: process.argv[2] }));`)
    const literal = '& echo literal'
    const action = { id: 'command', label: 'Run bridge', kind: 'command', command: [process.execPath, script, literal] } as const
    writeFileSync(config, JSON.stringify({ actions: [action] }))
    expect(await core.rpc('lines.exits', {})).toEqual([action])

    git('init', '-b', 'main')
    git('config', 'user.name', 'Line Bridge Tester')
    git('config', 'user.email', 'line-bridge@example.test')
    git('commit', '--allow-empty', '-m', 'start')
    const from = git('rev-parse', 'HEAD')
    const origin = { source: 'bridge://fixture', externalId: 'fixture:exit' }
    const { conversation } = await core.rpc('lines.create', entry({ origin }))
    git('commit', '--allow-empty', '-m', 'first')
    git('commit', '--allow-empty', '-m', 'second')
    const to = git('rev-parse', 'HEAD')

    const outcome = await core.rpc('lines.runExit', { id: conversation.id, actionId: action.id })
    expect(outcome).toMatchObject({ actionId: action.id, ok: true, status: 0 })
    const output = JSON.parse(outcome.output ?? '')
    expect(output.arg).toBe(literal)
    const payload = LineExitPayload.parse(output.payload)
    expect(payload).toMatchObject({
      event: 'line.exit', lineId: conversation.id, origin,
      location: { nodeId: 'local', dir: workspace, branch: 'main', commits: { from, to, count: 2 } }
    })
    expect(payload.timestamp).toBeGreaterThan(0)
    expect(path.isAbsolute(payload.artifacts.lineIndex)).toBe(false)
    expect(readFileSync(path.join(workspace, payload.artifacts.lineIndex), 'utf8')).toContain(conversation.id)
    expect(payload.artifacts.outputsDir).toMatch(/^\.conclave\/outputs\/[^/]+$/)
  })

  it('posts the exit payload with a stable idempotency key and returns the bridge link', async () => {
    const { conversation } = await core.rpc('lines.create', entry())
    const action = { id: 'webhook', label: 'Send to bridge', kind: 'webhook', url: 'https://example.test/exits' } as const
    const receipt = 'https://example.test/receipts/42'
    const delivered: Request[] = []
    const fetchExit: typeof fetch = async (input, init) => {
      delivered.push(new Request(input, init))
      return Response.json({ url: receipt }, { status: 202 })
    }
    const first = await runLineExit(action, conversation, [], { fetch: fetchExit })
    const second = await runLineExit(action, conversation, [], { fetch: fetchExit })
    expect(first).toMatchObject({ actionId: action.id, ok: true, status: 202, url: receipt })
    expect(second).toMatchObject({ actionId: action.id, ok: true, status: 202, url: receipt })
    expect(delivered).toHaveLength(2)
    const [posted, retried] = delivered
    expect(posted?.url).toBe(action.url)
    expect(posted?.method).toBe('POST')
    expect(posted?.headers.get('Content-Type')).toBe('application/json')
    const key = posted?.headers.get('Idempotency-Key')
    expect(key).toBeTruthy()
    expect(retried?.headers.get('Idempotency-Key')).toBe(key)
    expect(LineExitPayload.parse(await posted?.json())).toMatchObject({ event: 'line.exit', lineId: conversation.id })
  })

  it('persists the peer CLI setting and adds only the opt-in environment to launches', async () => {
    expect(await core.rpc('system.hello', { protocolVersion: PROTOCOL_VERSION }))
      .toMatchObject({ protocolVersion: PROTOCOL_VERSION, features: expect.arrayContaining(['line-bridge']) })
    const { conversation } = await core.rpc('lines.create', entry({ title: 'Peer CLI' }))
    expect(conversation.peerCliEnabled).toBeFalsy()
    expect(await core.rpc('conversations.setPeerCli', { id: conversation.id, enabled: true })).toMatchObject({ peerCliEnabled: true })
    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({ peerCliEnabled: true })

    const launch = async (id: string) => {
      const text = 'Reply to this exact prompt.'
      await core.rpc('conversations.submit', { id, ref: randomUUID(), text })
      await expect.poll(() => core.conversations.messages(id).find((message) => message.role === 'assistant')?.text)
        .toBe(`echo: ${text}`)
      return core.daemon.spawns.find((spawn) => spawn.env?.[PROCESS_OWNER_ENV] === processOwner({ kind: 'conversation', id }))
    }
    const enabled = await launch(conversation.id)
    expect(enabled?.env).toMatchObject({ CONCLAVE_HOME: home, CONCLAVE_CONVERSATION_ID: conversation.id })

    const { conversation: disabledLine } = await core.rpc('lines.create', entry())
    await core.rpc('conversations.setPeerCli', { id: disabledLine.id, enabled: true })
    expect(await core.rpc('conversations.setPeerCli', { id: disabledLine.id, enabled: false })).toMatchObject({ peerCliEnabled: false })
    const disabled = await launch(disabledLine.id)
    expect(disabled).toBeDefined()
    expect(disabled?.env?.CONCLAVE_CONVERSATION_ID).toBeFalsy()
    expect(disabled?.env?.CONCLAVE_HOME).toBeFalsy()
    expect(disabled?.unsetEnv).toEqual(['CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID'])
    const launchArgs = (args: string[] | undefined) => args?.filter((_, index) => args[index - 1] !== '--session-id')
    expect(launchArgs(disabled?.args)).toEqual(launchArgs(enabled?.args))
    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: disabledLine.id })).toMatchObject({ peerCliEnabled: false })
  })
})
