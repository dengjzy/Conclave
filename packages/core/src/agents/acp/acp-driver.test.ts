import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@conclave/protocol'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from './acp-driver'
import type { AcpDialect } from './acp-dialect'

// An agent that speaks plain ACP and adds nothing: what a new agent's dialect starts from.
const plain: AcpDialect = { name: 'Plain', idPrefix: 'plain', modes: { ask: 'default', plan: 'plan' } }
const OPTIONS: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const Request = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), error: z.looseObject({ code: z.number() }).optional() })
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] }

const receive = (driver: AcpDriver, frame: unknown, at = 2) => driver.apply({ dir: 'in', at, frame })
const due = (driver: AcpDriver) => {
  const frames = driver.due()
  frames.forEach((frame) => driver.apply({ dir: 'out', at: 1, frame }))
  return frames.map((frame) => Request.parse(frame))
}
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

function opened(options: ChatStageOptions = OPTIONS, dialect = plain): AcpDriver {
  const driver = new AcpDriver(dialect, 'stage', options)
  due(driver)
  // Listing auth methods asks nothing of a dialect that names none: the CLI is signed in on its own.
  receive(driver, { id: 'plain-init', result: { protocolVersion: 1, authMethods: [{ id: 'oauth' }] } })
  due(driver)
  receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
  return driver
}

describe('ACP without a dialect of its own', () => {
  it('opens a session with nothing but the standard handshake', () => {
    const driver = new AcpDriver(plain, 'stage', OPTIONS)
    const [init] = due(driver)
    expect(init).toMatchObject({ id: 'plain-init', method: 'initialize', params: { clientCapabilities: { terminal: false } } })
    expect(JSON.stringify(init)).not.toContain('_meta')
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, authMethods: [{ id: 'oauth' }] } })
    expect(due(driver).map((frame) => frame.method)).toEqual(['session/new'])
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(driver.ready()).toBe(true)
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'plan'] })
  })

  it('keeps known config and permission choices when new variants are mixed in', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('hello').logged })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'config_option_update', configOptions: [
      { id: 'unknown', type: 'flag', name: 'Future flag', currentValue: true },
      { id: 'model', category: 'model', name: 'Models', currentValue: 'next-model', options: [{ type: 'future' }, { value: 'next-model', name: 'Next model' }] }
    ] } } })
    expect(items(driver, 'state').at(-1)).toMatchObject({ model: 'next-model', models: [{ id: 'next-model' }] })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { kind: 'new-tool-kind' }, options: [
      { optionId: 'future', name: 'Future choice', kind: 'allow_in_future_scope' },
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' }
    ] } })
    expect(items(driver, 'approval')).toMatchObject([{ tool: 'new-tool-kind', choices: [{ id: 'yes', decision: 'allow' }] }])
    expect(driver.activity()).toBe('awaiting')
  })

  it('ignores a previous peer prompt reply while the next peer prompt awaits its own id', () => {
    const driver = opened()
    const send = (ref: string) => {
      const {logged} = driver.send(ref)
      driver.apply({dir: 'out', at: 1, frame: logged, ref})
      return z.union([z.string(), z.number()]).parse(Request.parse(logged).id)
    }
    const complete = (id: string | number) => receive(driver, {id, result: {stopReason: 'end_turn'}})
    const first = send('peer:first')
    complete(first)
    const next = send('peer:next')
    complete(first)
    expect(driver.activeTurnRef()).toBe('peer:next')
    expect(driver.items.get('turn:peer:next')).toBeUndefined()
    complete(next)
    expect(driver.items.get('turn:peer:next')).toMatchObject({state: 'completed'})
  })

  it('runs a turn: streamed reply, a command named by its kind, an approval, the end', () => {
    const driver = opened()
    const message = driver.send('hello')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    expect(Request.parse(message.wire)).toMatchObject({ id: 'plain-prompt-1', method: 'session/prompt' })
    expect(driver.turnSignal(message.logged, 'out')).toBe('prompt')

    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Running the tests.' } } } })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId: 'call', title: 'pnpm test', kind: 'execute', status: 'pending', rawInput: { command: 'pnpm test' } } } })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'call', title: 'pnpm test', kind: 'execute' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    expect(driver.activity()).toBe('awaiting')
    const [approval] = items(driver, 'approval')
    expect(approval).toMatchObject({ tool: 'commandExecution', title: 'pnpm test' })
    const answer = driver.respond(approval!.requestId, { decision: 'allow', choice: 'yes' })
    expect(answer).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'yes' } } }])
    answer.forEach((frame) => driver.apply({ dir: 'out', at: 4, frame }))

    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call', status: 'completed', rawOutput: { exitCode: 0 } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    // The command itself, as Claude's and Codex's cards show one, not the JSON it came in.
    expect(items(driver, 'tool')[0]).toMatchObject({ name: 'commandExecution', input: 'pnpm test', status: 'done', execution: { status: 'completed', exitCode: 0 } })
    expect(items(driver, 'turn')[0]).toMatchObject({ state: 'completed', error: null })
    expect(driver.takeMessages().map((each) => each.role)).toEqual(['user', 'assistant'])
  })

  it('refuses an edit of a reference project itself, and leaves other requests to the user', () => {
    const driver = opened({ ...OPTIONS, references: ['/refs/docs'] })
    driver.apply({ dir: 'out', at: 3, frame: driver.send('hello').logged })
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    const ask = (id: number, toolCall: object) => receive(driver, { id, method: 'session/request_permission', params: { sessionId: 'session', toolCall, options } })
    ask(7, { toolCallId: 'edit', title: 'Edit `/refs/docs/README.md`', kind: 'edit', content: [{ type: 'diff', path: '/refs/docs/README.md', oldText: 'a', newText: 'b' }] })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(items(driver, 'approval')[0]).toMatchObject({ resolution: 'denied', detail: expect.stringContaining('/refs/docs/README.md') })
    // Antigravity names the file in the request's locations, with no diff.
    ask(10, { toolCallId: 'write', title: 'Run write_to_file?', kind: 'edit', locations: [{ path: '/refs/docs/new.md' }], rawInput: { TargetFile: '/refs/docs/new.md' } })
    expect(due(driver)).toEqual([{ jsonrpc: '2.0', id: 10, result: { outcome: { outcome: 'selected', optionId: 'no' } } }])
    expect(driver.activity()).not.toBe('awaiting')
    // Reading there, editing elsewhere, or a folder that only shares the name, is the user's to answer.
    ask(8, { toolCallId: 'read', title: 'Read', kind: 'read', locations: [{ path: '/refs/docs/README.md' }] })
    ask(9, { toolCallId: 'other', title: 'Edit', kind: 'edit', rawInput: { filePath: '/refs/docs-v2/README.md' } })
    expect(due(driver)).toEqual([])
    expect(items(driver, 'approval').filter((item) => item.resolution === null)).toHaveLength(2)
  })

  it('still asks for a recognized plan review when its diff references a read-only project in bypass', () => {
    const driver = opened({ ...OPTIONS, references: ['/reference'], allowBypass: true, preferred: { permissionMode: 'bypass' } }, {
      ...plain, clientBypass: { baseMode: 'ask' }, permissionPrompt: () => ({ kind: 'plan', text: 'Review the proposed changes', runMode: 'ask' })
    })
    expect(items(driver, 'state')).toMatchObject([{ permissionMode: 'bypass' }])
    driver.apply({ dir: 'out', at: 3, frame: driver.send('review').logged })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session',
      toolCall: { title: 'Review plan', content: [{ type: 'diff', path: '/reference/design.md', oldText: 'before', newText: 'after' }] },
      options: [{ optionId: 'go', name: 'Proceed', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }]
    } })
    expect(driver.due()).toEqual([])
    expect(driver.activity()).toBe('awaiting')
    expect(items(driver, 'approval')).toMatchObject([{ tool: 'ExitPlanMode', resolution: null }])
  })

  it('answers a bare decision with the option of its kind, and refuses one it offers none of', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('hello').logged })
    receive(driver, { id: 7, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'call', title: 'pnpm test', kind: 'execute' }, options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const [approval] = items(driver, 'approval')
    expect(driver.respond(approval!.requestId, { decision: 'allow' })).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'yes' } } }])
    expect(driver.respond(approval!.requestId, { decision: 'allowForSession' })).toEqual([{ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'always' } } }])

    receive(driver, { id: 8, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'other', title: 'rm', kind: 'execute' }, options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
    const second = items(driver, 'approval').find((item) => item.requestId !== approval!.requestId)
    expect(() => driver.respond(second!.requestId, { decision: 'allow' })).toThrow(expect.objectContaining({ reason: 'chat-option-invalid' }))
  })

  it('shows no input for a call on a file its title names, and the rest of a search\'s', () => {
    const driver = opened()
    driver.apply({ dir: 'out', at: 3, frame: driver.send('look').logged })
    const call = (toolCallId: string, kind: string, rawInput: unknown) => receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'tool_call', toolCallId, title: kind, kind, status: 'completed', rawInput } } })
    call('read', 'read', { path: '/work/a.ts' })
    call('search', 'search', { path: '/work', pattern: 'TODO' })
    expect(items(driver, 'tool').map((tool) => [tool.title, tool.input])).toEqual([['/work/a.ts', null], ['/work', '{"path":"/work","pattern":"TODO"}']])
  })

  it('sends project instructions once on the wire and keeps references out of writable roots', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, extraDirs: ['/notes/vault'], instructions: 'Review /notes/vault' })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: true } } } })
    const [session] = due(driver)
    expect(session).toMatchObject({ method: 'session/new', params: { additionalDirectories: ['/notes/vault'] } })
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    const first = driver.send('hello')
    expect(Request.parse(first.wire).params).toMatchObject({ prompt: [{ type: 'text', text: 'Review /notes/vault\n\nhello' }] })
    expect(Request.parse(first.logged).params).toEqual({ sessionId: 'session', prompt: [{ type: 'text', text: 'hello' }] })
    driver.apply({ dir: 'out', at: 3, frame: first.logged })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(Request.parse(driver.send('again').wire).params).toMatchObject({ prompt: [{ type: 'text', text: 'again' }] })
    const reading = new AcpDriver(plain, 'stage', { ...OPTIONS, references: ['/notes/vault'] })
    due(reading)
    receive(reading, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: true } } } })
    expect(JSON.stringify(due(reading))).not.toContain('additionalDirectories')
  })

  it('gives extra folders to an agent that names the capability with an object, as the protocol now does', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, extraDirs: ['/other'] })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } } } })
    expect(driver.failure()).toBeNull()
    expect(due(driver)).toEqual([expect.objectContaining({ method: 'session/new', params: expect.objectContaining({ additionalDirectories: ['/other'] }) })])
  })

  it('refuses requests from extensions it never declared', () => {
    const driver = opened()
    const message = driver.send('hello')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { id: 8, method: 'cursor/ask_question', params: { toolCallId: 'q', questions: [{ id: 'a', prompt: 'Which?', options: [] }] } })
    expect(items(driver, 'question')).toEqual([])
    expect(due(driver)).toContainEqual(expect.objectContaining({ id: 8, error: expect.objectContaining({ code: -32601 }) }))
  })

  it('passes Markdown conventions only on the first wire prompt', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, instructions: '普通 Markdown，使用相对路径链接' })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    const first = driver.send('hello')
    expect(JSON.stringify(first.wire)).toContain('普通 Markdown')
    expect(JSON.stringify(first.wire)).toContain('相对路径链接')
    expect(JSON.stringify(first.wire)).not.toContain('Obsidian')
    expect(JSON.stringify(first.logged)).not.toContain('普通 Markdown')
    driver.apply({ dir: 'out', at: 3, frame: first.logged })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn' } })
    expect(JSON.stringify(driver.send('again').wire)).not.toContain('普通 Markdown')
  })

  it('switches modes by the ids its dialect maps Conclave\'s to', () => {
    const driver = opened()
    expect(Request.parse(driver.setOption('permissionMode', 'plan')[0])).toMatchObject({ method: 'session/set_mode', params: { modeId: 'plan' } })
    expect(() => driver.setOption('permissionMode', 'readOnly')).toThrow()
  })

  it('counts a turn\'s tokens as its answer reports them, cache in the input and reasoning in the output', () => {
    const driver = opened()
    const turn = (n: number, usage: unknown, cost?: number) => {
      const message = driver.send(`turn ${n}`)
      driver.apply({ dir: 'out', at: 3, frame: message.logged })
      if (cost !== undefined) receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: cost, currency: 'USD' } } } })
      receive(driver, { id: `plain-prompt-${n}`, result: { stopReason: 'end_turn', ...(usage ? { usage } : {}) } })
      return items(driver, 'turn').at(-1)
    }
    // The session's cost is a running total: a turn's is what it added.
    expect(turn(1, { inputTokens: 100, outputTokens: 20, thoughtTokens: 5, cachedReadTokens: 900, totalTokens: 1025 }, 0.25)).toMatchObject({
      usage: { input: 1000, output: 25 },
      metering: { models: [{ input: 1000, output: 25, cacheRead: 900, cacheWrite: null, costUsd: 0.25 }], reportedCostUsd: 0.25 }
    })
    expect(turn(2, { inputTokens: 10, outputTokens: 2 }, 0.4)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { reportedCostUsd: 0.15 } })
    // An agent that reports neither leaves the turn without: nothing is made up.
    const silent = turn(3, null)
    expect(silent).not.toHaveProperty('usage')
    expect(silent).not.toHaveProperty('metering')
    // Token reporting does not mean the provider also reported a zero-dollar bill.
    expect(turn(4, { inputTokens: 10, outputTokens: 2 })).toMatchObject({ metering: { reportedCostUsd: null, models: [{ costUsd: null }] } })
  })

  it('keeps native options and metering from the ACP server', () => {
    const models = { currentModelId: 'configured/chat', availableModels: [{ modelId: 'opencode/big-pickle', name: 'Big Pickle' }, { modelId: 'configured/chat', name: 'ark-code-latest' }] }
    const start = (model: string) => {
      const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, preferred: { model } })
      due(driver)
      receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
      due(driver)
      receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes, models } })
      return driver
    }
    const driver = start('configured/chat')
    expect(driver.failure()).toBeNull()
    expect(items(driver, 'state').at(-1)?.models.map(model => model.id)).toEqual(['opencode/big-pickle', 'configured/chat'])
    const message = driver.send('hi')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 0.5, currency: 'USD' } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } })
    expect(items(driver, 'turn').at(-1)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { models: [{ costUsd: 0.5 }], reportedCostUsd: 0.5 } })
    expect(() => driver.setOption('model', 'unknown')).toThrow(expect.objectContaining({ reason: 'chat-option-invalid' }))
  })

  it('leaves a resumed session\'s first cost unknown: its running total before the turn is not known', () => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, resume: 'session' })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { modes } })
    const message = driver.send('again')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    receive(driver, { method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 3, currency: 'USD' } } } })
    receive(driver, { id: 'plain-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } })
    expect(items(driver, 'turn').at(-1)).toMatchObject({ usage: { input: 10, output: 2 }, metering: { reportedCostUsd: null } })
  })

  it.each([
    { capabilities: { sessionCapabilities: { resume: {} } }, method: 'session/resume', message: 'Session not found', detail: undefined, lost: true },
    { capabilities: { loadSession: true }, method: 'session/load', message: 'Invalid params', detail: 'Session "old" does not exist', lost: true },
    { capabilities: { sessionCapabilities: { resume: {} } }, method: 'session/resume', message: 'Invalid params', detail: 'MCP executable not found', lost: false },
    { capabilities: { loadSession: true }, method: 'session/load', message: 'Session not found', detail: 'Request timed out', lost: false }
  ])('classifies $method with $message ($detail)', ({ capabilities, method, message, detail, lost }) => {
    const driver = new AcpDriver(plain, 'stage', { ...OPTIONS, resume: 'old' })
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1, agentCapabilities: capabilities } })
    expect(due(driver)).toMatchObject([{ method, params: { sessionId: 'old' } }])
    receive(driver, { id: 'plain-session', error: { code: -32602, message, data: { message: detail } } })
    expect(driver.sessionLost()).toBe(lost)
    expect(driver.failure()).toBe(`${method}: ${detail ?? message}`)
    expect(driver.ready()).toBe(false)
    expect(due(driver)).toEqual([])
  })

  it.each(['', '   ', undefined])('does not expose an empty ID (%j) from session/new', (sessionId) => {
    const driver = new AcpDriver(plain, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    expect(due(driver)).toMatchObject([{ method: 'session/new' }])
    receive(driver, { id: 'plain-session', result: { sessionId } })
    expect(driver.providerSessionId()).toBeNull()
    expect(driver.failure()).toContain('ID')
    expect(driver.sessionLost()).toBe(false)
  })

  it('handles session/prompt error with Session not found, marks session lost, and offers retryTurn notice', () => {
    const driver = new AcpDriver(plain, 'stage', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, { id: 'plain-session', result: { sessionId: 'session', modes } })
    expect(driver.ready()).toBe(true)
    expect(driver.sessionLost()).toBe(false)

    const message = driver.send('run long command')
    driver.apply({ dir: 'out', at: 3, frame: message.logged })
    expect(driver.activity()).toBe('running')

    receive(driver, {
      id: 'plain-prompt-1',
      error: { code: -32603, message: 'Internal error: Session not found: session' }
    })

    expect(driver.sessionLost()).toBe(true)
    expect(driver.ready()).toBe(false)
    expect(driver.failure()).toContain('Session not found')
    expect(items(driver, 'turn').at(-1)).toMatchObject({ state: 'failed', error: 'Internal error: Session not found: session' })
    const notices = items(driver, 'notice')
    expect(notices.at(-1)).toMatchObject({
      level: 'warning',
      action: { kind: 'retryTurn' }
    })
  })

  it('extracts per-model variant efforts from models.availableModels when configOptions lists base models', () => {
    const driver = new AcpDriver(plain, 'stage-variants', OPTIONS)
    due(driver)
    receive(driver, { id: 'plain-init', result: { protocolVersion: 1 } })
    due(driver)
    receive(driver, {
      id: 'plain-session',
      result: {
        sessionId: 'session',
        modes,
        models: {
          currentModelId: 'gemini-3.1-pro-high',
          availableModels: [
            { modelId: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
            { modelId: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' },
            { modelId: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }
          ]
        },
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            currentValue: 'claude-sonnet-4-6',
            options: [
              { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
              { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' }
            ]
          }
        ]
      }
    })
    expect(items(driver, 'state').at(-1)?.models).toEqual([
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', description: null, efforts: [], isDefault: true },
      { id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', description: null, efforts: ['low', 'high'], isDefault: false }
    ])
  })
})
