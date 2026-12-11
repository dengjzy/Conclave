import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { duplexPair, Readable } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { describe, expect, it } from 'vitest'
import {
  PROTOCOL_VERSION, RpcRequest, isRpcMethod, rpcNotificationSchemas, rpcSchemas
} from '@conclave/protocol'
import type {
  ChatItem, Conversation, ConversationMessage, Environment, RpcMethod, RpcNotificationName, RpcNotificationParams
} from '@conclave/protocol'

interface RpcClient {
  request(method: string, params?: object, timeout?: number): Promise<unknown>
  close(): void
}

interface CliIo {
  stdin: Readable
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  env: NodeJS.ProcessEnv
  connect(home: string, notify: (method: string, params: unknown) => void): Promise<RpcClient>
}

const { parseAgentCliArgs, runAgentCli }: {
  parseAgentCliArgs(argv: string[]): unknown
  runAgentCli(home: string, command: string, args: string[], io: CliIo): Promise<unknown>
} = await import(new URL('../../../scripts/agent-cli.mjs', import.meta.url).href)
const { connectLocalCore }: {
  connectLocalCore(
    endpoint: { url: string; token: string },
    notify: (method: string, params: unknown) => void,
    createSocket: (url: URL) => WebSocket
  ): Promise<RpcClient>
} = await import(new URL('../../../scripts/local-core-rpc.mjs', import.meta.url).href)

const ID = '6feb5d17-22d1-4baa-8e3b-0606300b5847'
const REMOTE_ID = '4f6594eb-8ed8-474f-ba44-c222e0112601'
const STAGE = '0c0753f0-3306-434c-8e72-6dcc18ae6bea'
const HANDOFF_STAGE = '06d58878-0127-4bd9-8709-a962b16e20ff'
const TOKEN = randomUUID()
const LOCAL_ENVIRONMENT = {
  checks: [
    { tool: 'git', status: 'ok', version: '2.50.0', path: '/bin/git', signedIn: null },
    { tool: 'codex', status: 'ok', version: '0.9.0', path: '/bin/codex', signedIn: true },
    { tool: 'claude', status: 'missing', version: null, path: null, signedIn: null }
  ],
  searchPath: ['/bin'], checkedAt: 1
} satisfies Environment
const REMOTE_ENVIRONMENT = {
  checks: [{ tool: 'pi', status: 'ok', version: '0.4.0', path: '/bin/pi', signedIn: false }],
  searchPath: ['/bin'], checkedAt: 2
} satisfies Environment

function conversation(changes: Partial<Conversation> = {}): Conversation {
  return {
    id: ID, title: 'Example', titleLocked: false, agent: 'codex', workspacePath: '/repo',
    projectPaths: ['/repo'], managedWorkspace: false, sessionId: null, starting: false,
    createdAt: 1, updatedAt: 1, chat: { turn: 'idle' }, ...changes
  }
}

function message(sequence: number, role: ConversationMessage['role'], text: string, chat = conversation()): ConversationMessage {
  return { sequence, conversationId: chat.id, stageId: STAGE, role, agent: chat.agent, text, eventKey: `event-${sequence}`, complete: true, createdAt: sequence }
}

function turn(id: string, state: 'completed' | 'failed' | 'interrupted' = 'completed'): ChatItem {
  return { kind: 'turn', id, stageId: STAGE, revision: 1, at: Date.now(), state, error: null, durationMs: 10, usage: null }
}

type WireRequest = ReturnType<typeof RpcRequest.parse>
type RpcContext = {
  notify<N extends RpcNotificationName>(method: N, params: RpcNotificationParams<N>): void
  later(action: () => void): void
}
type RpcHandler = (params: unknown, context: RpcContext) => unknown

type CliServer = {
  run(command: string, args: string[], input?: string, env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }>
  requests: WireRequest[]
}

async function withCliServer(handlers: Partial<Record<RpcMethod, RpcHandler>>, exercise: (cli: CliServer) => Promise<void>) {
  const http = createServer()
  const server = new WebSocketServer({ server: http })
  const url = 'http://127.0.0.1'
  const timers = new Set<NodeJS.Timeout>()
  const requests: WireRequest[] = []
  try {
    server.on('connection', (socket, upgrade) => {
      if (new URL(upgrade.url ?? '/', url).searchParams.get('token') !== TOKEN) {
        socket.close(1008, 'Invalid token')
        return
      }
      const context: RpcContext = {
        notify(method, params) {
          if (socket.readyState !== WebSocket.OPEN) return
          socket.send(JSON.stringify({ jsonrpc: '2.0', method, params: rpcNotificationSchemas[method].parse(params) }))
        },
        later(action) { timers.add(setTimeout(action, 25)) }
      }
      socket.on('message', (data) => {
        const request = RpcRequest.parse(JSON.parse(data.toString()))
        requests.push(request)
        try {
          const { method, params } = request
          if (!isRpcMethod(method)) throw new Error(`Unknown RPC ${method}`)
          const handler = handlers[method]
          if (!handler) throw new Error(`Unexpected RPC ${method}`)
          const schema = rpcSchemas[method]
          const result = schema.result.parse(handler(schema.params.parse(params), context))
          socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
        } catch (error) {
          socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, data: { reason: String(error) } } }))
        }
      })
    })
    await exercise({
      requests,
      async run(command, args, input, env = {}) {
        let stdout = ''
        let stderr = ''
        await runAgentCli('/unused-core-home', command, args, {
          stdin: Readable.from(input === undefined ? [] : [Buffer.from(input)]),
          stdout: { write(text) { stdout += text } },
          stderr: { write(text) { stderr += text } },
          env,
          connect: (_home, notify) => connectLocalCore({ url, token: TOKEN }, notify, (address) => {
            // Run the real HTTP upgrade and WebSocket frames in a sandbox without TCP listeners.
            const [client, peer] = duplexPair()
            const serverSocket = Object.assign(peer, { setTimeout() { return this } })
            http.emit('connection', serverSocket)
            return new WebSocket(address, { createConnection: () => client, perMessageDeflate: false })
          })
        })
        return { stdout, stderr }
      }
    })
  } finally {
    for (const timer of timers) clearTimeout(timer)
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const emptyChat = { items: [], before: null }

function requestSequence(requests: WireRequest[]) {
  return requests.map(({ method, params }) => ({ method, params }))
}

function acceptedPrompt(params: unknown, changes: Partial<Conversation> = {}) {
  const { ref, text } = rpcSchemas['conversations.submit'].params.parse(params)
  return conversation({
    starting: true, ...changes,
    initialMessage: { ref, text, images: [], at: 1, phase: 'accepted', error: null }
  })
}

function withPhase(chat: Conversation, phase: NonNullable<Conversation['initialMessage']>['phase'], error: string | null = null): Conversation {
  if (!chat.initialMessage) throw new Error('Missing test initial message')
  return { ...chat, initialMessage: { ...chat.initialMessage, phase, error } }
}

describe('parseAgentCliArgs', () => {
  it('rejects the retired provider flag before launching anything', () => {
    expect(() => parseAgentCliArgs(['ask', '--agent', 'codex', '--provider', 'legacy', 'hello'])).toThrow('--provider has been retired')
  })

  it('parses flags and repeated paths and treats everything after -- as prompt text', () => {
    expect(parseAgentCliArgs([
      'ask', '--agent', 'codex', '--node', 'peer', '--dir', '/remote path', '--dir', '/another',
      '--mode', 'readOnly', '--model', 'model', '--effort', 'low',
      '--no-wait', '--stream', '--timeout', '30', '--json', '--', '--literal', 'prompt'
    ])).toMatchObject({
      command: 'ask', args: {
        agent: 'codex', node: 'peer', dir: ['/remote path', '/another'], mode: 'readOnly',
        model: 'model', effort: 'low', noWait: true, stream: true, json: true,
        positionals: ['--literal', 'prompt']
      }
    })
    expect(parseAgentCliArgs(['send', ID, '--json', '-'])).toMatchObject({
      command: 'send', args: { json: true, positionals: [ID, '-'] }
    })
  })

  it.each([
    ['ask', '--agent', 'codex', 'question'],
    ['send', ID, 'follow-up'],
    ['handoff', ID, '--to', 'pi'],
    ['wait', ID]
  ])('accepts --progress for %s', (command, ...positionals) => {
    expect(parseAgentCliArgs([command, ...positionals, '--progress'])).toMatchObject({
      command, args: { progress: true }
    })
  })

  it.each([
    [['ask', '--', 'hello'], /--agent/],
    [['ask', '--agent', '--json'], /--agent/],
    [['ask', '--agent', 'codex', '--mode', 'unknown'], /mode/],
    [['ask', '--agent', 'codex', '--timeout', '-1'], /timeout/],
    [['agents', '--unknown'], /--unknown/],
    [['send', '--json'], /conversation/i],
    [['handoff', ID], /--to/],
    [['read', ID, '--limit', '1.5'], /limit/],
    [['stop', ID, 'extra'], /stop|extra|argument/i],
    [['wait', '--json'], /conversation/i],
    [['wait', ID, 'extra'], /wait|extra|argument/i],
    [['wait', ID, '--progress=true'], /--progress/]
  ])('rejects invalid arguments %j', (argv, error) => {
    expect(() => parseAgentCliArgs(argv)).toThrow(error)
  })
})

describe('Agent CLI over Core WebSocket RPC', () => {
  it('shows local and remote agents and refreshes the local inventory on request', async () => {
    await withCliServer({
      'system.environment': () => LOCAL_ENVIRONMENT,
      'nodes.inspect': () => ({
        id: 'peer', label: 'Peer', transport: { kind: 'core', url: 'http://127.0.0.1' }, status: 'online',
        core: { daemon: true, pty: true, compatible: true, serverVersion: 'test', protocolVersion: PROTOCOL_VERSION, environment: REMOTE_ENVIRONMENT }
      })
    }, async ({ run, requests }) => {
      const local = await run('agents', [])
      expect(local.stdout).toMatch(/codex.*(?:ready|yes)/i)
      expect(local.stdout).not.toMatch(/\bgit\b/i)
      const refreshed = await run('agents', ['--node', 'local', '--refresh', '--json'])
      const remote = await run('agents', ['--node', 'peer', '--json'])
      expect(JSON.parse(refreshed.stdout)).toEqual(LOCAL_ENVIRONMENT)
      expect(JSON.parse(remote.stdout)).toEqual(REMOTE_ENVIRONMENT)
      expect(remote.stderr).toBe('')
      expect(requestSequence(requests)).toEqual([
        { method: 'system.environment', params: { refresh: false } },
        { method: 'system.environment', params: { refresh: true } },
        { method: 'nodes.inspect', params: { id: 'peer' } }
      ])
    })
  })

  it('lists and filters agents across online Core nodes even if a peer cannot be inspected', async () => {
    const peer = { id: 'peer', label: 'Peer', transport: { kind: 'core', url: 'http://127.0.0.1' }, status: 'online' }
    const remote = {
      ...peer, core: { daemon: true, pty: true, compatible: true, serverVersion: 'test', protocolVersion: PROTOCOL_VERSION, environment: REMOTE_ENVIRONMENT }
    }
    await withCliServer({
      'system.environment': () => LOCAL_ENVIRONMENT,
      'nodes.list': () => [
        { id: 'local', label: 'This machine', transport: { kind: 'local' }, status: 'online' },
        peer,
        { ...peer, id: 'flaky' },
        { ...peer, id: 'offline', status: 'offline' },
        { id: 'ssh', label: 'SSH', transport: { kind: 'ssh', host: 'example.test' }, status: 'online' }
      ],
      'nodes.inspect': (params) => {
        if (rpcSchemas['nodes.inspect'].params.parse(params).id === 'flaky') throw new Error('Connection failed')
        return remote
      }
    }, async ({ run, requests }) => {
      const listing = await run('agents', ['--all-nodes'])
      expect(listing.stdout).toBe([
        'NODE\tAGENT\tINSTALLED\tREADY\tVERSION',
        'local\tcodex\tyes\tyes\t0.9.0',
        'local\tclaude\tno\tno\t',
        'peer\tpi\tyes\tno\t0.4.0', ''
      ].join('\n'))
      const env = { CONCLAVE_PEER_TARGETS: JSON.stringify([{ nodeId: 'local', agent: 'codex' }, { nodeId: 'peer', agent: 'pi' }]) }
      const filtered = await run('agents', ['--all-nodes', '--json', '--refresh'], undefined, env)
      expect(JSON.parse(filtered.stdout)).toEqual({ nodes: [
        { nodeId: 'local', label: 'This machine', environment: { ...LOCAL_ENVIRONMENT, checks: [LOCAL_ENVIRONMENT.checks[1]] } },
        { nodeId: 'peer', label: 'Peer', environment: REMOTE_ENVIRONMENT }
      ] })
      const single = await run('agents', ['--node', 'peer', '--json'], undefined, {
        CONCLAVE_PEER_TARGETS: JSON.stringify([{ nodeId: 'local', agent: 'pi' }])
      })
      expect(JSON.parse(single.stdout)).toEqual({ ...REMOTE_ENVIRONMENT, checks: [] })
      expect(requestSequence(requests)).toEqual([
        { method: 'system.environment', params: { refresh: false } },
        { method: 'nodes.list', params: {} },
        { method: 'nodes.inspect', params: { id: 'peer' } },
        { method: 'nodes.inspect', params: { id: 'flaky' } },
        { method: 'system.environment', params: { refresh: true } },
        { method: 'nodes.list', params: {} },
        { method: 'nodes.inspect', params: { id: 'peer' } },
        { method: 'nodes.inspect', params: { id: 'flaky' } },
        { method: 'nodes.inspect', params: { id: 'peer' } }
      ])
    })
  })

  it('hides archived conversations unless --all is given and scopes by node', async () => {
    const active = conversation({ chat: { turn: 'running' }, nodeId: 'peer' })
    const archived = conversation({ id: REMOTE_ID, title: 'Archived', archivedAt: 2, nodeId: 'peer' })
    await withCliServer({ 'conversations.list': () => [active, archived] }, async ({ run, requests }) => {
      const compact = await run('ls', [])
      expect(compact.stdout.trim().split('\n')).toEqual([expect.stringMatching(`${ID}.*peer.*codex.*running.*Example`)])
      const all = await run('ls', ['--node', 'peer', '--all', '--json'])
      expect(JSON.parse(all.stdout)).toEqual([active, archived])
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.list', params: {} },
        { method: 'conversations.list', params: { nodeId: 'peer' } }
      ])
    })
  })

  it('watches before submitting and waits past the initial idle and delivery notifications', async () => {
    const messages = [message(1, 'user', '--prompt text'), message(2, 'assistant', 'Reply from Codex')]
    let settled = false
    await withCliServer({
      'conversations.create': () => conversation(),
      'conversations.watchChat': () => emptyChat,
      'conversations.submit': (params, { notify, later }) => {
        const accepted = acceptedPrompt(params)
        const idle = { ...withPhase(accepted, 'starting'), starting: false, sessionId: 'session' }
        notify('conversations.changed', { conversation: idle })
        later(() => {
          notify('conversations.changed', { conversation: withPhase(idle, 'sending') })
          notify('conversations.changed', { conversation: withPhase(idle, 'sent') })
          later(() => {
            notify('conversations.changed', { conversation: { ...withPhase(idle, 'sent'), chat: { turn: 'running' } } })
            notify('conversations.chatDelta', { conversationId: ID, itemId: 'reply', append: 'Reply from Codex' })
            settled = true
            notify('conversations.changed', { conversation: withPhase(idle, 'sent') })
          })
        })
        return accepted
      },
      'conversations.messages': () => settled ? messages : []
    }, async ({ run, requests }) => {
      const { stdout, stderr } = await run('ask', ['--agent', 'codex', '--model', 'model', '--effort', 'high', '--mode', 'autoEdit', '--stream', '--json', '--', '--prompt', 'text'])
      expect(JSON.parse(stdout)).toEqual({ conversationId: ID, nodeId: 'local', agent: 'codex', status: 'completed', reply: 'Reply from Codex', messages })
      expect(stderr).toBe('')
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.create', params: { agent: 'codex', projectPaths: [process.cwd()], permissionMode: 'acceptEdits', model: 'model', effort: 'high', allowBypass: false, deferStart: true } },
        { method: 'conversations.watchChat', params: { id: ID } },
        { method: 'conversations.submit', params: { id: ID, text: '--prompt text', ref: expect.stringMatching(/^[\da-f-]{36}$/) } },
        { method: 'conversations.messages', params: { id: ID } }
      ])
    })
  })

  it('rejects immediately when Core cannot deliver the first message', async () => {
    await withCliServer({
      'conversations.create': () => conversation(),
      'conversations.watchChat': () => emptyChat,
      'conversations.submit': (params, { notify }) => {
        const accepted = acceptedPrompt(params)
        notify('conversations.changed', { conversation: withPhase(accepted, 'failed', 'Agent failed to start') })
        return accepted
      }
    }, async ({ run, requests }) => {
      await expect(run('ask', ['--agent', 'codex', '--timeout', '30', 'hello'])).rejects.toThrow('Agent failed to start')
      expect(requests.map(({ method }) => method)).toEqual(['conversations.create', 'conversations.watchChat', 'conversations.submit'])
    })
  })

  it('times out when the initial message is accepted but its turn never starts', async () => {
    await withCliServer({
      'conversations.create': () => conversation(),
      'conversations.watchChat': () => emptyChat,
      'conversations.submit': (params) => acceptedPrompt(params)
    }, async ({ run, requests }) => {
      await expect(run('ask', ['--agent', 'codex', '--timeout', '0.5', 'hello'])).rejects.toThrow(`Timed out waiting for conversation ${ID}`)
      expect(requests.map(({ method }) => method)).toEqual(['conversations.create', 'conversations.watchChat', 'conversations.submit'])
    })
  })

  it('submits piped input on a remote node without sending the local working directory', async () => {
    const remote = conversation({ id: REMOTE_ID, agent: 'pi', nodeId: 'peer', projectPaths: [] })
    await withCliServer({
      'conversations.create': () => remote,
      'conversations.watchChat': () => emptyChat,
      'conversations.submit': (params) => acceptedPrompt(params, remote)
    }, async ({ run, requests }) => {
      const { stdout } = await run('ask', ['--agent', 'pi', '--node', 'peer', '--no-wait', '--json'], 'stdin prompt\n')
      expect(JSON.parse(stdout)).toMatchObject({ conversationId: REMOTE_ID, nodeId: 'peer', agent: 'pi', status: 'submitted' })
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.create', params: { agent: 'pi', nodeId: 'peer', projectPaths: [], allowBypass: false, deferStart: true } },
        { method: 'conversations.watchChat', params: { id: REMOTE_ID } },
        { method: 'conversations.submit', params: { id: REMOTE_ID, text: 'stdin prompt', ref: expect.stringMatching(/^[\da-f-]{36}$/) } }
      ])
    })
  })

  it.each([
    { title: 'Caller Line', expected: { label: 'Caller Line' }, destination: 'local' },
    { title: 'x'.repeat(301), nodeId: 'caller-node', expected: { label: 'x'.repeat(300), nodeId: 'caller-node' }, destination: 'peer' },
    { title: null, expected: {}, destination: 'local' }
  ])('records caller provenance for a permitted ask to $destination', async ({ title, nodeId, expected, destination }) => {
    const created = conversation({ id: REMOTE_ID, nodeId: destination })
    await withCliServer({
      'conversations.get': () => {
        if (title === null) throw new Error('Caller not found')
        return conversation({ title, nodeId })
      },
      'conversations.create': () => created,
      'conversations.watchChat': () => emptyChat,
      'conversations.submit': (params) => acceptedPrompt(params, created)
    }, async ({ run, requests }) => {
      const { stdout } = await run('ask', ['--agent', 'codex', '--node', destination, '--no-wait', '--json', 'Check this'], undefined, {
        CONCLAVE_CONVERSATION_ID: ID,
        CONCLAVE_PEER_TARGETS: JSON.stringify([{ nodeId: destination, agent: 'codex' }])
      })
      expect(JSON.parse(stdout)).toMatchObject({ conversationId: REMOTE_ID, nodeId: destination, status: 'submitted' })
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.get', params: { id: ID } },
        { method: 'conversations.create', params: {
          agent: 'codex', nodeId: destination, projectPaths: destination === 'local' ? [process.cwd()] : [], allowBypass: false, deferStart: true,
          origin: { source: 'conclave://line', externalId: ID, ...expected }
        } },
        { method: 'conversations.watchChat', params: { id: REMOTE_ID } },
        { method: 'conversations.submit', params: { id: REMOTE_ID, text: 'Check this', ref: expect.stringMatching(/^[\da-f-]{36}$/) } }
      ])
    })
  })

  it('rejects disallowed ask and handoff targets before calling the mutation', async () => {
    await withCliServer({ 'conversations.get': () => conversation({ nodeId: 'peer' }) }, async ({ run, requests }) => {
      const env = { CONCLAVE_PEER_TARGETS: JSON.stringify([{ nodeId: 'local', agent: 'codex' }, { nodeId: 'peer', agent: 'claude' }]) }
      await expect(run('ask', ['--agent', 'claude', 'Check this'], undefined, env)).rejects.toThrow(
        'Peer CLI target local:claude is not allowed. Allowed targets: local:codex, peer:claude.'
      )
      await expect(run('ask', ['--agent', 'codex', '--node', 'peer', 'Check this'], undefined, env)).rejects.toThrow('peer:codex is not allowed')
      await expect(run('handoff', [ID, '--to', 'codex', '--node', 'peer'], undefined, env)).rejects.toThrow('peer:codex is not allowed')
      await expect(run('handoff', [ID, '--to', 'codex'], undefined, env)).rejects.toThrow('peer:codex is not allowed')
      await expect(run('ask', ['--agent', 'codex', 'Check this'], undefined, { CONCLAVE_PEER_TARGETS: '[]' })).rejects.toThrow('Allowed targets: (none)')
      expect(requestSequence(requests)).toEqual([{ method: 'conversations.get', params: { id: ID } }])
    })
  })

  it.each(['{', 'null', '[{"nodeId":"local","agent":1}]'])('rejects a malformed peer target allowlist for ask and handoff (%s)', async (targets) => {
    await withCliServer({}, async ({ run, requests }) => {
      const env = { CONCLAVE_PEER_TARGETS: targets }
      await expect(run('ask', ['--agent', 'codex', 'Check this'], undefined, env)).rejects.toThrow('CONCLAVE_PEER_TARGETS must be a JSON array')
      await expect(run('handoff', [ID, '--to', 'codex'], undefined, env)).rejects.toThrow('CONCLAVE_PEER_TARGETS must be a JSON array')
      expect(requests).toEqual([])
    })
  })

  it.each([
    { options: [], progress: '' },
    { options: ['--progress'], progress: '[conclave] starting\n[conclave] running: Read — Review input\n' }
  ])('continues a stopped conversation and streams the new reply with options $options', async ({ options, progress }) => {
    const active = conversation({ sessionId: 'session' })
    const history = [message(1, 'user', 'Previous prompt'), message(2, 'assistant', 'Previous reply')]
    const reply = 'New reply'
    let messages = history
    await withCliServer({
      'conversations.get': () => conversation(),
      'conversations.continue': (_params, { notify }) => {
        notify('conversations.changed', { conversation: { ...active, starting: true } })
        return active
      },
      'conversations.watchChat': () => ({ items: [turn('old-turn')], before: null }),
      'conversations.messages': () => messages,
      'conversations.send': (_params, { notify, later }) => {
        notify('conversations.changed', { conversation: active })
        later(() => {
          notify('conversations.changed', { conversation: { ...active, chat: { turn: 'running', doing: { tool: 'Read', title: 'Review input' } } } })
          notify('conversations.chatItems', { conversationId: ID, items: [
            turn('old-turn'),
            { kind: 'assistant', id: 'new-reply', stageId: STAGE, revision: 1, at: 1, text: 'New ', streaming: true }
          ] })
          notify('conversations.chatDelta', { conversationId: ID, itemId: 'new-reply', append: 'reply' })
          messages = [...history, message(3, 'user', 'next prompt'), message(4, 'assistant', reply)]
          notify('conversations.chatItems', { conversationId: ID, items: [
            { kind: 'assistant', id: 'new-reply', stageId: STAGE, revision: 2, at: 1, text: reply, streaming: false },
            turn('new-turn')
          ] })
        })
        return { ok: true }
      }
    }, async ({ run, requests }) => {
      const { stdout, stderr } = await run('send', [ID, '--stream', ...options, '-'], 'next prompt\n')
      expect(stdout.trim()).toBe(reply)
      expect(stderr).toBe(`${progress}[conclave] conversation: ${ID}\n`)
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.get', params: { id: ID } },
        { method: 'conversations.continue', params: { id: ID } },
        { method: 'conversations.watchChat', params: { id: ID } },
        { method: 'conversations.messages', params: { id: ID } },
        { method: 'conversations.send', params: { id: ID, text: 'next prompt', ref: expect.stringMatching(/^[\da-f-]{36}$/) } },
        { method: 'conversations.messages', params: { id: ID } }
      ])
    })
  })

  it('returns the latest assistant message immediately when the conversation is idle', async () => {
    const messages = [
      message(1, 'assistant', 'Earlier reply'),
      message(2, 'assistant', 'Latest reply'),
      message(3, 'user', 'Follow-up')
    ]
    await withCliServer({
      'conversations.get': () => conversation(),
      'conversations.watchChat': () => emptyChat,
      'conversations.messages': () => messages
    }, async ({ run, requests }) => {
      const { stdout, stderr } = await run('wait', [ID, '--stream', '--timeout', '1'])
      expect(stdout).toBe('Latest reply\n')
      expect(stderr).toBe(`[conclave] conversation: ${ID}\n`)
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.get', params: { id: ID } },
        { method: 'conversations.watchChat', params: { id: ID } },
        { method: 'conversations.messages', params: { id: ID } }
      ])
    })
  })

  it.each([
    { state: null, status: 'completed' },
    { state: 'interrupted', status: 'interrupted' }
  ] as const)('returns $status when an already-running turn ends during watchChat', async ({ state, status }) => {
    const messages = [message(1, 'assistant', 'Current reply')]
    await withCliServer({
      'conversations.get': () => conversation({ chat: { turn: 'running' } }),
      'conversations.watchChat': (_params, { notify }) => {
        const items = state ? [turn('current-turn', state)] : []
        if (items.length) notify('conversations.chatItems', { conversationId: ID, items })
        notify('conversations.changed', { conversation: conversation() })
        return { items: [turn('old-turn'), ...items], before: null }
      },
      'conversations.messages': () => messages
    }, async ({ run }) => {
      const { stdout, stderr } = await run('wait', [ID, '--json', '--timeout', '1'])
      expect(JSON.parse(stdout)).toEqual({ conversationId: ID, nodeId: 'local', agent: 'codex', status, reply: 'Current reply', messages })
      expect(stderr).toBe('')
    })
  })

  it('streams the current reply from its existing prefix and live deltas', async () => {
    const prior: ChatItem = { kind: 'assistant', id: 'old-reply', stageId: STAGE, revision: 1, at: 1, text: 'Prior reply', streaming: false }
    const partial: ChatItem = { kind: 'assistant', id: 'current-reply', stageId: STAGE, revision: 1, at: 3, text: 'Current ', streaming: true }
    const messages = [message(1, 'assistant', 'Prior reply'), message(2, 'assistant', 'Current reply')]
    await withCliServer({
      'conversations.get': () => conversation({ chat: { turn: 'running' } }),
      'conversations.watchChat': (_params, { notify, later }) => {
        later(() => {
          notify('conversations.chatDelta', { conversationId: ID, stageId: STAGE, itemId: partial.id, append: 'reply' })
          notify('conversations.chatItems', { conversationId: ID, items: [
            { ...partial, revision: 2, text: 'Current reply', streaming: false },
            turn('current-turn')
          ] })
        })
        return { items: [prior, turn('old-turn'), partial], before: null }
      },
      'conversations.messages': () => messages
    }, async ({ run }) => {
      const { stdout, stderr } = await run('wait', [ID, '--stream', '--timeout', '1'])
      expect(stdout).toBe('Current reply')
      expect(stderr).toBe(`[conclave] conversation: ${ID}\n`)
    })
  })

  it('waits through startup and reports changed progress on stderr without duplicating updates or corrupting JSON', async () => {
    const starting = acceptedPrompt({ id: ID, ref: randomUUID(), text: 'Inspect the repo' }, { starting: false })
    const sent = withPhase(starting, 'sent')
    const running = { ...sent, chat: { turn: 'running' } } as const
    const reading = { ...running, chat: { turn: 'running', doing: { tool: 'Read', title: 'Inspect\nsources' } } } as const
    const readingAgain = { ...reading, updatedAt: 2 }
    const testing = { ...running, chat: { turn: 'running', doing: { tool: null, title: 'Run checks' } } } as const
    const history = [message(1, 'assistant', 'Prior reply')]
    const messages = [...history, message(2, 'assistant', 'Inspected the repo')]
    let settled = false
    await withCliServer({
      'conversations.get': () => starting,
      'conversations.watchChat': (_params, { notify, later }) => {
        later(() => {
          for (const update of [withPhase(starting, 'starting'), withPhase(starting, 'sending'), sent]) {
            notify('conversations.changed', { conversation: update })
          }
          later(() => {
            for (const update of [running, reading, readingAgain, testing]) {
              notify('conversations.changed', { conversation: update })
            }
            settled = true
            notify('conversations.chatItems', { conversationId: ID, items: [turn('current-turn')] })
          })
        })
        return { items: [turn('old-turn')], before: null }
      },
      'conversations.messages': () => settled ? messages : history
    }, async ({ run }) => {
      const { stdout, stderr } = await run('wait', [ID, '--progress', '--stream', '--json', '--timeout', '1'])
      expect(JSON.parse(stdout)).toEqual({ conversationId: ID, nodeId: 'local', agent: 'codex', status: 'completed', reply: 'Inspected the repo', messages })
      expect(stderr).toBe([
        '[conclave] starting\n',
        '[conclave] running\n',
        '[conclave] running: Read — Inspect sources\n',
        '[conclave] running: Run checks\n'
      ].join(''))
    })
  })

  it('reads the last messages and stops the conversation with clean JSON output', async () => {
    const messages = [message(1, 'user', 'Question'), message(2, 'assistant', 'Answer'), message(3, 'user', 'Follow-up')]
    const stopped = conversation({ lastExit: { code: null, at: 10 } })
    await withCliServer({
      'conversations.messages': () => messages,
      'conversations.stop': () => stopped
    }, async ({ run, requests }) => {
      const read = await run('read', [ID, '--limit', '2', '--json'])
      const stop = await run('stop', [ID, '--json'])
      expect(JSON.parse(read.stdout)).toEqual(messages.slice(-2))
      expect(JSON.parse(stop.stdout)).toEqual(stopped)
      expect([read.stderr, stop.stderr]).toEqual(['', ''])
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.messages', params: { id: ID } },
        { method: 'conversations.stop', params: { id: ID } }
      ])
    })
  })

  it('waits on the new remote handoff ID and recognizes a turn completed before the watch', async () => {
    const remote = conversation({ id: REMOTE_ID, agent: 'pi', nodeId: 'peer', sessionId: 'peer-session' })
    const initial = acceptedPrompt({ id: REMOTE_ID, ref: randomUUID(), text: 'Handoff context' }, remote)
    const messages = [message(1, 'user', 'Handoff context', remote), message(2, 'assistant', 'Taken over', remote)]
    await withCliServer({
      'conversations.handoff': () => initial,
      'conversations.watchChat': (params) => rpcSchemas['conversations.watchChat'].params.parse(params).id === REMOTE_ID
        ? { items: [turn('handoff-turn')], before: null } : emptyChat,
      'conversations.messages': (params) => rpcSchemas['conversations.messages'].params.parse(params).id === REMOTE_ID ? messages : []
    }, async ({ run, requests }) => {
      const { stdout, stderr } = await run('handoff', [
        ID, '--to', 'pi', '--node', 'peer', '--dir', '/first', '--dir', '/second', '--mode', 'bypass',
        '--model', 'other-model', '--effort', 'high', '--stop', '--stream', '--json', '--', '--keep going'
      ])
      expect(JSON.parse(stdout)).toEqual({ conversationId: REMOTE_ID, nodeId: 'peer', agent: 'pi', status: 'completed', reply: 'Taken over', messages })
      expect(stderr).toBe('')
      expect(requestSequence(requests)).toEqual([
        { method: 'conversations.watchChat', params: { id: ID } },
        { method: 'conversations.messages', params: { id: ID } },
        { method: 'conversations.handoff', params: { id: ID, agent: 'pi', nodeId: 'peer', projectPaths: ['/first', '/second'], permissionMode: 'bypass', model: 'other-model', effort: 'high', stopRunning: true, allowBypass: true, clientBypass: true, note: '--keep going' } },
        { method: 'conversations.watchChat', params: { id: REMOTE_ID } },
        { method: 'conversations.messages', params: { id: REMOTE_ID } }
      ])
    })
  })

  it.each([
    { destination: 'local', args: [], currentNode: undefined },
    { destination: 'peer', args: ['--node', 'peer'], currentNode: undefined },
    { destination: 'peer', args: [], currentNode: 'peer' }
  ])('hands off to a permitted target on $destination with node flags $args', async ({ destination, args, currentNode }) => {
    await withCliServer({
      'conversations.get': () => conversation({ nodeId: currentNode }),
      'conversations.handoff': () => conversation({ nodeId: destination, agent: 'pi' })
    }, async ({ run, requests }) => {
      const { stdout } = await run('handoff', [ID, '--to', 'pi', '--no-wait', '--json', ...args], undefined, {
        CONCLAVE_PEER_TARGETS: JSON.stringify([{ nodeId: destination, agent: 'pi' }])
      })
      expect(JSON.parse(stdout)).toMatchObject({ nodeId: destination, agent: 'pi', status: 'submitted' })
      expect(requestSequence(requests)).toEqual([
        ...(args.length ? [] : [{ method: 'conversations.get', params: { id: ID } }]),
        { method: 'conversations.handoff', params: {
          id: ID, agent: 'pi', allowBypass: false, stopRunning: false, note: '', ...(args.length ? { nodeId: destination } : {})
        } }
      ])
    })
  })

  it('ignores the former agent’s interrupted turn during a same-conversation handoff', async () => {
    const next = conversation({ agent: 'pi', sessionId: 'next-session' })
    const history = [message(1, 'user', 'Question'), message(2, 'assistant', 'Prior reply')]
    const reply = { ...message(3, 'assistant', 'Takeover reply', next), stageId: HANDOFF_STAGE }
    let messages = history
    await withCliServer({
      'conversations.watchChat': () => ({ items: [turn('prior-turn')], before: null }),
      'conversations.messages': () => messages,
      'conversations.handoff': (_params, { notify }) => {
        notify('conversations.chatItems', { conversationId: ID, items: [turn('turn-ref', 'interrupted')] })
        messages = [...history, reply]
        notify('conversations.chatItems', { conversationId: ID, items: [{ ...turn('turn-ref'), stageId: HANDOFF_STAGE }] })
        return next
      }
    }, async ({ run }) => {
      const { stdout } = await run('handoff', [ID, '--to', 'pi', '--stop', '--json'])
      expect(JSON.parse(stdout)).toEqual({ conversationId: ID, nodeId: 'local', agent: 'pi', status: 'completed', reply: reply.text, messages })
    })
  })
})
