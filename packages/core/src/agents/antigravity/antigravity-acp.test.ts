import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@conclave/protocol'
import type { ChatRecord, ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { antigravityDialect } from './antigravity-dialect'

// Shaped after `agy acp --stdio` (1.5.6).
const initialized = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: true, embeddedContext: true }, mcpCapabilities: { http: true, sse: true }, sessionCapabilities: { list: {}, resume: {}, close: {}, load: {} }, auth: { logout: {} } },
  authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'oauth-business', name: 'Log in with Gemini Enterprise' }, { id: 'gemini-api-key', name: 'Gemini API key' }, { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform' }],
  agentInfo: { name: 'Antigravity ACP Server', title: 'Google Antigravity', version: '1.5.6' }
}
const modes = [
  { id: 'default', name: 'Default' },
  { id: 'accept-edits', name: 'Accept Edits' },
  { id: 'auto', name: 'Auto' },
  { id: 'plan', name: 'Plan' }
]
const opened = {
  sessionId: 'dfd164ec-2ebf-4623-8400-51e4627faaad',
  modes: { currentModeId: 'default', availableModes: modes },
  models: {
    currentModelId: 'gemini-3.1-pro-high',
    availableModels: [
      { modelId: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
      { modelId: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' },
      { modelId: 'gemini-3-flash-minimal', name: 'Gemini 3 Flash (Minimal)' },
      { modelId: 'gemini-3-flash-high', name: 'Gemini 3 Flash (High)' },
      { modelId: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }
    ]
  },
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'claude-sonnet-4-6',
      options: [
        { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
        { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
        { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }
      ]
    },
    { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: modes.map(({ id, name }) => ({ value: id, name })) }
  ]
}

const Request = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional() })
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

function start(options: Partial<ChatStageOptions> = {}, session = opened) {
  const driver = new AcpDriver(antigravityDialect, 'stage', { cwd: '/project', extraDirs: [], resume: null, ...options })
  const records: ChatRecord[] = []
  const apply = (record: ChatRecord) => { records.push(record); driver.apply(record) }
  const receive = (frame: unknown) => apply({ dir: 'in', at: records.length, frame })
  const due = () => driver.due().map((frame) => { apply({ dir: 'out', at: records.length, frame }); return Request.parse(frame) })
  const sent = [...due()]
  receive({ id: 'antigravity-init', result: initialized })
  sent.push(...due())
  receive({ id: 'antigravity-auth', result: {} })
  sent.push(...due())
  receive({ id: 'antigravity-session', result: session })
  sent.push(...due())
  return { driver, apply, receive, due, sent, records }
}

const once = { optionId: 'allow', name: 'Allow', kind: 'allow_once' }
const always = { optionId: 'always', name: 'Always allow', kind: 'allow_always' }
const deny = { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
const permission = (id: number, toolCall: object, options = [once, deny]) => ({
  id, method: 'session/request_permission', params: { sessionId: opened.sessionId, toolCall, options }
})
const search = { toolCallId: 'search', title: 'search_web', kind: 'search' }
const selected = (id: number, optionId: string) => ({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId } } })

describe('Antigravity ACP', () => {
  it('signs in with Google, opens a session with MCP, and preserves per-model variant efforts', () => {
    const { driver, sent } = start({ mcp: { command: 'node', args: ['mcp.js'] } })
    expect(sent.map((frame) => frame.method)).toEqual(['initialize', 'authenticate', 'session/new'])
    expect(sent[1]?.params).toEqual({ methodId: 'oauth-personal' })
    expect(sent[2]?.params).toMatchObject({ cwd: '/project', mcpServers: [{ name: 'conclave', command: 'node', args: ['mcp.js'] }] })
    expect(driver.ready()).toBe(true)
    const state = items(driver, 'state').at(-1)
    expect(state?.models).toEqual([
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
      { id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', description: null, efforts: ['low', 'high'], isDefault: false },
      { id: 'gemini-3-flash', label: 'Gemini 3 Flash', description: null, efforts: ['minimal', 'high'], isDefault: false }
    ])
    expect(state?.permissionMode).toBe('ask')
  })

  it('switches to Accept Edits for acceptEdits', () => {
    const { driver, receive, due, sent } = start({ preferred: { permissionMode: 'acceptEdits' } })
    const change = sent.at(-1)
    expect(change?.method).toBe('session/set_config_option')
    expect(change?.params).toMatchObject({ configId: 'mode', value: 'accept-edits' })
    receive({ id: change?.id, result: { configOptions: opened.configOptions.map((config) => config.id === 'mode' ? { ...config, currentValue: 'accept-edits' } : config) } })
    due()
    expect(driver.ready()).toBe(true)
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('acceptEdits')
  })

  it('leaves web approvals to the user in native Auto', () => {
    const { driver, apply, receive, sent } = start({ allowBypass: true, preferred: { permissionMode: 'auto' } })
    expect(sent.at(-1)?.params).toMatchObject({ configId: 'mode', value: 'auto' })
    receive({ id: sent.at(-1)?.id, result: {} })
    expect(items(driver, 'state').at(-1)).toMatchObject({ permissionMode: 'auto', permissionModes: ['ask', 'acceptEdits', 'auto', 'plan', 'bypass'] })
    apply({ dir: 'out', at: 10, frame: driver.send('search').logged })
    receive(permission(1, search))
    expect(driver.due()).toEqual([])
    expect(driver.activity()).toBe('awaiting')
    expect(items(driver, 'approval')).toMatchObject([{ title: 'search_web', resolution: null }])
  })

  it('answers ordinary requests once in bypass, while protecting reference edits and user interactions', () => {
    const options = { allowBypass: true, references: ['/reference'], preferred: { permissionMode: 'bypass' } }
    const { driver, apply, receive, due, sent, records } = start(options)
    expect(sent.at(-1)?.params).toMatchObject({ configId: 'mode', value: 'auto' })
    receive({ id: sent.at(-1)?.id, result: {} })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('bypass')
    apply({ dir: 'out', at: 10, frame: driver.send('search').logged })
    const replay = () => {
      const restored = new AcpDriver(antigravityDialect, 'stage', { cwd: '/project', extraDirs: [], resume: null, ...options })
      records.forEach((record) => restored.apply(record))
      expect(restored.items.list()).toEqual(driver.items.list())
      expect(restored.due()).toEqual(driver.due())
    }
    receive(permission(1, search, [always, deny, once]))
    replay()
    expect(due()).toEqual([selected(1, 'allow')])
    replay()
    receive(permission(2, search, [always, deny]))
    expect(due()).toEqual([selected(2, 'always')])
    expect(items(driver, 'approval')).toEqual([])
    expect(driver.activity()).toBe('running')
    receive(permission(3, { toolCallId: 'edit', kind: 'edit', rawInput: { TargetFile: '/reference/README.md' } }))
    expect(due()).toEqual([selected(3, 'deny')])
    expect(items(driver, 'approval')).toMatchObject([{ resolution: 'denied' }])

    receive(permission(4, { toolCallId: 'interaction_12345678', title: 'Which project?' }, [{ ...once, optionId: '1', name: 'First project' }]))
    receive(permission(5, { toolCallId: 'interaction_abcdef01', title: 'Proceed with the implementation plan?' }, [once, deny]))
    expect(due()).toEqual([])
    expect(driver.activity()).toBe('awaiting')
    expect(items(driver, 'question').map((item) => item.questions[0]?.question)).toEqual(['Which project?', 'Proceed with the implementation plan?'])
    expect(driver.respond('number:5', { decision: 'allow', answers: { question: ['deny'] } })).toEqual([selected(5, 'deny')])
    replay()
  })

  it('replays hot switches and clears bypass immediately when agy leaves its base mode', () => {
    const { driver, apply, receive, records } = start({ allowBypass: true })
    const choose = (value: string) => {
      const frames = driver.setOption('permissionMode', value)
      apply({ dir: 'option', at: records.length, option: 'permissionMode', value })
      for (const frame of frames) {
        apply({ dir: 'out', at: records.length, frame })
        receive({ id: Request.parse(frame).id, result: {} })
      }
      expect(items(driver, 'state').at(-1)?.permissionMode).toBe(value)
      const restored = new AcpDriver(antigravityDialect, 'stage', { cwd: '/project', extraDirs: [], resume: null, allowBypass: true })
      records.forEach((record) => restored.apply(record))
      expect(restored.items.list()).toEqual(driver.items.list())
      expect(restored.due()).toEqual([])
      return frames
    }
    expect(choose('bypass')).toMatchObject([{ params: { configId: 'mode', value: 'auto' } }])
    expect(choose('auto')).toEqual([])
    expect(choose('ask')).toMatchObject([{ params: { value: 'default' } }])
    choose('auto')
    expect(choose('bypass')).toEqual([])
    const update = (update: object) => receive({ method: 'session/update', params: { sessionId: opened.sessionId, update } })
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'auto' })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('auto')
    choose('bypass')
    update({ sessionUpdate: 'config_option_update', configOptions: opened.configOptions })
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'auto' })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('auto')
  })

  it('replays a rejected switch after an early native Auto update, preserving bypass across unrelated option failures', () => {
    const { driver, apply, receive, records } = start({ allowBypass: true })
    const change = (option: 'permissionMode' | 'model' | 'effort', value: string) => {
      const frames = driver.setOption(option, value)
      apply({ dir: 'option', option, value, at: records.length })
      frames.forEach((frame) => apply({ dir: 'out', frame, at: records.length }))
      return frames.map((frame) => Request.parse(frame).id)
    }
    const [id] = change('permissionMode', 'bypass')
    receive({ method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: 'auto' } } })
    receive({ id, error: { code: -32602, message: 'Mode rejected' } })
    expect(driver.optionResult({ id })).toEqual({ pending: false, error: 'Mode rejected' })
    expect(items(driver, 'state').at(-1)?.permissionMode).toBe('auto')
    apply({ dir: 'out', frame: driver.send('search').logged, at: records.length })
    receive(permission(7, search))
    const replay = new AcpDriver(antigravityDialect, 'stage', { cwd: '/project', extraDirs: [], resume: null, allowBypass: true })
    records.forEach((record) => replay.apply(record))
    expect(replay.items.list()).toEqual(driver.items.list())
    expect(replay.activity()).toBe('awaiting')
    expect(replay.due()).toEqual([])
    driver.respond('number:7', { decision: 'deny' }).forEach((frame) => apply({ dir: 'out', frame, at: records.length }))
    receive({ id: 'antigravity-prompt-1', result: { stopReason: 'end_turn' } })
    expect(change('permissionMode', 'bypass')).toEqual([])
    for (const [option, value] of [['model', 'gemini-3-flash'], ['effort', 'low']] as const) {
      const [id] = change(option, value)
      receive({ id, error: { code: -32602, message: 'Not available' } })
      expect(items(driver, 'state').at(-1)?.permissionMode).toBe('bypass')
    }
  })

  it.each([
    { restrictions: { allowBypass: false }, reason: 'chat-option-invalid', mode: 'ask' },
    { restrictions: { allowBypass: true, planOnly: true }, reason: 'plan-only', mode: 'plan' },
    { restrictions: { allowBypass: true, readOnly: true }, reason: 'plan-only', mode: 'plan' }
  ])('refuses bypass with $restrictions on startup, change and replay', ({ restrictions, reason, mode }) => {
    const { driver, apply, receive, sent } = start({ ...restrictions, preferred: { permissionMode: 'bypass' } })
    if (sent.at(-1)?.method === 'session/set_config_option') receive({ id: sent.at(-1)?.id, result: {} })
    expect(driver.ready()).toBe(true)
    expect(() => driver.setOption('permissionMode', 'bypass')).toThrow(expect.objectContaining({ reason }))
    apply({ dir: 'option', at: 25, option: 'permissionMode', value: 'bypass' })
    const state = items(driver, 'state').at(-1)
    expect(state?.permissionModes).not.toContain('bypass')
    expect(state?.permissionMode).toBe(mode)
  })

  it('only offers client bypass if the CLI advertises the native base mode', () => {
    const session = structuredClone(opened)
    session.configOptions = session.configOptions.map((entry) => entry.category === 'mode'
      ? { ...entry, options: entry.options.filter((option) => option.value !== 'auto') } : entry)
    const { driver } = start({ allowBypass: true }, session)
    expect(items(driver, 'state').at(-1)?.permissionModes).not.toContain('bypass')
    expect(() => driver.setOption('permissionMode', 'bypass')).toThrow(expect.objectContaining({ reason: 'chat-option-invalid' }))
  })

  it('only recognizes known or advertised thought levels in model ID suffixes', () => {
    const session = structuredClone(opened)
    const model = session.configOptions.find((entry) => entry.id === 'model')
    const thought = session.configOptions.find((entry) => entry.id === 'thought_level')
    model?.options.push({ value: 'gemini-pro-orchestrator', name: 'Orchestrator' })
    thought?.options.push({ value: 'adaptive', name: 'Adaptive' })
    session.models.availableModels.push(
      { modelId: 'gemini-pro-orchestrator-neon', name: 'Neon' },
      { modelId: 'gemini-pro-orchestrator-argon', name: 'Argon' },
      { modelId: 'gemini-3-flash-adaptive', name: 'Flash adaptive' }
    )
    const { driver } = start({}, session)
    const models = items(driver, 'state').at(-1)?.models
    expect(models?.find((entry) => entry.id === 'gemini-pro-orchestrator')?.efforts).toEqual([])
    expect(models?.find((entry) => entry.id === 'gemini-3-flash')?.efforts).toEqual(['minimal', 'high', 'adaptive'])
  })

  it('starts a stage that must stay read-only in plan mode', () => {
    const { driver, receive, due, sent } = start({ readOnly: true })
    const change = sent.at(-1)
    expect(change?.method).toBe('session/set_config_option')
    expect(change?.params).toMatchObject({ configId: 'mode', value: 'plan' })
    receive({ id: change?.id, result: { configOptions: opened.configOptions.map((config) => config.id === 'mode' ? { ...config, currentValue: 'plan' } : config) } })
    due()
    expect(driver.ready()).toBe(true)
    const state = items(driver, 'state').at(-1)
    expect(state?.permissionMode).toBe('plan')
    expect(state?.permissionModes).toEqual(['plan'])
    expect(() => driver.setOption('permissionMode', 'acceptEdits')).toThrow('只读成员不能换模式')
  })

  it('names the other projects only on the wire of its first prompt when additionalDirectories is unsupported', () => {
    const { driver } = start({ extraDirs: ['/other'] })
    const { wire, logged } = driver.send('hello')
    expect(JSON.stringify(wire)).toContain('- /other')
    expect(JSON.stringify(logged)).not.toContain('/other')
  })

  it('shows a command by its command line', () => {
    const { driver, apply, receive } = start()
    apply({ dir: 'out', at: 10, frame: driver.send('list the files').logged })
    receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls -la', kind: 'execute', status: 'pending', rawInput: { command_line: 'ls -la', working_dir: '/project' } } } })
    receive({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { combinedOutput: 'total 0', exitCode: 0 } } } })
    const tool = items(driver, 'tool').find((item) => item.id === 'tool:t1')
    expect(tool).toMatchObject({ name: 'commandExecution', title: 'ls -la', status: 'done', execution: { status: 'completed', exitCode: 0 } })
    expect(JSON.stringify(tool?.input)).toContain('ls -la')
  })

  it('supports agy 1.5.6 modes, native additionalDirectories, and slash command updates', () => {
    const driver = new AcpDriver(antigravityDialect, 'stage-156', {
      cwd: '/project',
      extraDirs: ['/extra-repo'],
      resume: null,
      preferred: { permissionMode: 'plan' }
    })
    const records: ChatRecord[] = []
    const apply = (record: ChatRecord) => { records.push(record); driver.apply(record) }
    const receive = (frame: unknown) => apply({ dir: 'in', at: records.length, frame })
    const due = () => driver.due().map((frame) => { apply({ dir: 'out', at: records.length, frame }); return Request.parse(frame) })

    due()
    receive({
      id: 'antigravity-init',
      result: {
        ...initialized,
        agentCapabilities: {
          ...initialized.agentCapabilities,
          sessionCapabilities: { list: {}, resume: {}, close: {}, load: {}, additionalDirectories: {} }
        }
      }
    })
    due()
    receive({ id: 'antigravity-auth', result: {} })
    const sessionRequests = due()
    expect(sessionRequests[0]?.method).toBe('session/new')
    expect(sessionRequests[0]?.params).toMatchObject({ cwd: '/project', additionalDirectories: ['/extra-repo'] })

    receive({
      id: 'antigravity-session',
      result: opened
    })
    const modeSwitch = due()
    expect(modeSwitch[0]?.params).toMatchObject({ configId: 'mode', value: 'plan' })
    receive({
      id: modeSwitch[0]?.id,
      result: {
        configOptions: opened.configOptions.map((entry) => entry.id === 'mode' ? { ...entry, currentValue: 'plan' } : entry)
      }
    })
    due()
    receive({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: opened.sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'compact', description: 'Compact conversation context' }]
        }
      }
    })

    expect(driver.ready()).toBe(true)
    const state = items(driver, 'state').at(-1)
    expect(state?.permissionMode).toBe('plan')
    expect(state?.permissionModes).toEqual(['ask', 'acceptEdits', 'auto', 'plan'])
    expect(state?.commands).toEqual([{ name: 'compact', description: 'Compact conversation context', argumentHint: null }])

    // Because 1.5.6 accepts `additionalDirectories` natively in `session/new`, the first prompt is untampered.
    const { wire } = driver.send('hello')
    expect(JSON.stringify(wire)).not.toContain('/extra-repo')
  })
})
