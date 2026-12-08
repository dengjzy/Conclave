import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import type { ChatDriver, ChatRecord, ChatStageOptions } from '../../chat-driver'
import { freehand, freehandBridge } from './freehand-adapter'
import { detectFreehand, parseFreehandModels } from './freehand-cli'
import { FreehandDriver } from './freehand-driver'

const session = '20261207-221055-2c14bb'
const defaults = { cwd: '/fixture', extraDirs: [], resume: null }
const fixture = new URL('./fixtures/freehand-0.1.3.jsonl', import.meta.url)
const shim = new URL('./fixtures/fake-freehand.mjs', import.meta.url)

function recording(options: ChatStageOptions = defaults) {
  const live: ChatDriver = new FreehandDriver('stage', options)
  const log: ChatRecord[] = []
  let at = 0
  function record(entry: Omit<Extract<ChatRecord, { dir: 'in' | 'out' }>, 'at'> & { ref?: string }) {
    const full = { ...entry, at: ++at }
    live.apply(full)
    const frame = full.dir === 'in' ? live.logged(full.frame, true) : full.frame
    if (frame !== null) log.push({ ...full, frame })
  }
  const out = (frame: unknown, ref?: string) => record({ dir: 'out', frame, ref })
  const incoming = (frame: unknown) => record({ dir: 'in', frame })
  function checkReplay() {
    const replay = new FreehandDriver('stage', { ...options, preferred: { model: 'changed-since-start' } })
    for (const entry of JSON.parse(JSON.stringify(log))) replay.apply(entry)
    expect(replay.items.list()).toEqual(live.items.list())
    expect(replay.takeMessages()).toEqual(live.takeMessages())
    expect(replay.activity()).toBe(live.activity())
    expect(replay.providerSessionId()).toBe(live.providerSessionId())
  }
  out(live.due()[0])
  incoming({ type: 'ready', ...(options.resume ? { sessionId: options.resume } : {}) })
  return { live, incoming, out, checkReplay }
}

async function realEvents(): Promise<unknown[]> {
  const lines = await readFile(fixture, 'utf8')
  return lines.trim().split('\n').map((line) => JSON.parse(line))
}

describe('Freehand driver', () => {
  it('streams and replays real 0.1.3 events, including command output and per-turn costs', async () => {
    const events = await realEvents()
    const { live, incoming, out, checkReplay } = recording()
    expect(live.ready()).toBe(true)
    expect(live.due()).toEqual([])
    out(live.send('fixture tool').logged, 'a')
    for (const event of events.slice(0, 8)) incoming(event)
    expect(live.activity()).toBe('running')
    expect(live.items.list()).toContainEqual(expect.objectContaining({ kind: 'assistant', text: 'The tool printed ', streaming: true }))
    live.items.drain()
    incoming(events[8])
    expect(live.items.drain().deltas).toEqual([{ itemId: 'assistant:a:2', append: 'fixture.' }])
    incoming(events[9])
    expect(live.items.list()).toContainEqual(expect.objectContaining({ kind: 'reasoning', text: 'Checking the fixture. ', streaming: false }))
    expect(live.items.get('tool:a:1')).toMatchObject({ name: 'commandExecution', input: 'printf "fixture\\n"', output: expect.stringMatching(/^fixture\n\[exit 0, .*s\]$/), status: 'done', execution: { exitCode: 0 } })
    expect(live.items.get('turn:a')).toMatchObject({ state: 'completed', usage: { input: 1569, output: 40 }, metering: { calls: 2, reportedCostUsd: 0.00348, models: [{ model: 'gpt-6-sol', cacheRead: 32, costUsd: 0.00348 }] } })
    expect(live.providerSessionId()).toMatch(/^20261207-/)
    out(live.send('fixture followup').logged, 'b')
    for (const event of events.slice(10)) incoming(event)
    expect(live.items.get('turn:b')).toMatchObject({ state: 'completed', usage: { input: 800, output: 20 }, metering: { calls: 1, reportedCostUsd: 0.001742 } })
    expect(live.items.get('assistant:b:1')).toMatchObject({ text: 'The session resumed.', streaming: false })
    checkReplay()
  })

  it('subtracts the saved totals after a bridge restart', async () => {
    const events = await realEvents()
    const result = events[9]
    const resumed = events[10]
    if (!result || typeof result !== 'object' || !('usage' in result) || !resumed || typeof resumed !== 'object' || !('id' in resumed) || typeof resumed.id !== 'string') throw new Error('invalid capture')
    const { live, incoming, out, checkReplay } = recording({ ...defaults, resume: resumed.id })
    out(live.send('fixture followup').logged, 'b')
    incoming({ type: 'usage_base', usage: result.usage })
    for (const event of events.slice(10)) incoming(event)
    expect(live.items.get('turn:b')).toMatchObject({ usage: { input: 800, output: 20 }, metering: { calls: 1, reportedCostUsd: 0.001742 } })
    checkReplay()
  })

  it.each([
    { terminal: { type: 'result', status: 'error', summary: 'less specific summary' }, state: 'failed', error: 'provider rejected the request', stop: false },
    { terminal: { type: 'turn_end', status: 'error', error: 'CLI failed before result' }, state: 'failed', error: 'provider rejected the request', stop: false },
    { terminal: { type: 'result', status: 'cancelled' }, state: 'interrupted', error: null, stop: false },
    { terminal: { type: 'turn_end', status: 'cancelled' }, state: 'interrupted', error: null, stop: true }
  ])('settles open items on $terminal.type ($terminal.status)', ({ terminal, state, error, stop }) => {
    const { live, out, incoming, checkReplay } = recording()
    out(live.send('fixture').logged, 'a')
    incoming({ type: 'text', delta: 'partial' })
    incoming({ type: 'tool_start', name: 'bash', args: { command: 'printf fixture' } })
    incoming({ type: 'tool_output', name: 'bash', chunk: 'fixture' })
    if (stop) out(live.interrupt()[0])
    if (state === 'failed') incoming({ type: 'error', message: 'provider rejected the request' })
    incoming(terminal)
    expect(live.items.get('turn:a')).toMatchObject({ state, error })
    expect(live.items.get('assistant:a:0')).toMatchObject({ text: 'partial', streaming: false })
    expect(live.items.get('tool:a:1')).toMatchObject({ status: state, output: 'fixture' })
    expect(live.activity()).toBe('idle')
    expect(live.ready()).toBe(true)
    checkReplay()
  })

  it('changes model and effort only while idle and waits for acknowledgment', () => {
    const { live, out, incoming, checkReplay } = recording()
    incoming({ type: 'models', output: 'fixture-model  (Fixture model)\nother/model\nnot a model\n' })
    expect(live.items.get('state')).toMatchObject({ permissionModes: ['ask'], models: [{ id: 'fixture-model', label: 'Fixture model' }, { id: 'other/model' }] })
    expect(() => live.setOption('permissionMode', 'readOnly')).toThrow()
    expect(() => live.setOption('model', 'absent')).toThrow()
    out(live.setOption('model', 'other/model')[0])
    expect(() => live.send('fixture')).toThrow(/确认/)
    incoming({ type: 'options', model: 'other/model', effort: null })
    expect(live.optionResult?.({})).toEqual({ pending: false, error: null })
    out(live.setOption('effort', 'xhigh')[0])
    incoming({ type: 'options', model: 'other/model', effort: 'xhigh' })
    expect(live.items.get('state')).toMatchObject({ model: 'other/model', effort: 'xhigh' })
    out(live.send('fixture').logged)
    expect(() => live.setOption('effort', 'max')).toThrow(/上一条/)
    checkReplay()
  })

  it('offers an effort reported by a newer CLI and keeps an active turn across unknown frames', () => {
    const { live, out, incoming, checkReplay } = recording()
    incoming({ type: 'options', model: 'next/model', effort: 'adaptive', upstreamField: true })
    expect(live.items.get('state')).toMatchObject({ model: 'next/model', effort: 'adaptive', models: [{ id: 'next/model', efforts: expect.arrayContaining(['adaptive']) }] })
    const [option] = live.setOption('effort', 'adaptive')
    expect(option).toEqual({ type: 'set_options', effort: 'adaptive' })
    out(option)
    incoming({ type: 'options', model: 'next/model', effort: 'adaptive' })
    out(live.send('fixture').logged, 'adaptive')
    incoming({ type: 'future_event', delta: 'ignored' })
    expect(live.activity()).toBe('running')
    incoming({ type: 'text', delta: 'OK', upstreamField: { value: 1 } })
    incoming({ type: 'result', status: 'done', model: 'next/model', effort: 'adaptive' })
    expect(live.items.get('assistant:adaptive:0')).toMatchObject({ text: 'OK', streaming: false })
    expect(live.items.get('turn:adaptive')).toMatchObject({ state: 'completed' })
    checkReplay()
  })

  it('keeps Freehand out of enforced read-only launches and provides a fallback effort list', async () => {
    const launch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }
    const stage = { stageId: 'stage', sessionsRoot: '/fixture', conversationId: 'chat', planOnly: false }
    await expect(freehand.launch?.prepare(stage, undefined, { ...launch, references: ['/reference'] })).rejects.toMatchObject({ reason: 'read-only-unsupported' })
    expect(freehand.session).toMatchObject({ folderBound: true, nativeFork: 'none' })
    expect(parseFreehandModels('gpt-6-sol\ngpt-6-sol\nError loading models')).toMatchObject([{ id: 'gpt-6-sol', efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }])
  })
})

it('runs a persistent bridge with resume, settings, errors and cancellation', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'conclave-freehand-'))
  try {
    const command = join(cwd, 'freehand')
    await writeFile(command, await readFile(shim), { mode: 0o700 })
    const home = join(cwd, 'home')
    const bridge = spawn(process.execPath, [freehandBridge], { env: { ...process.env, FREEHAND_HOME: home }, stdio: 'pipe' })
    const closed = once(bridge, 'close')
    const output = createInterface({ input: bridge.stdout })[Symbol.asyncIterator]()
    const next = async () => {
      const { value, done } = await output.next()
      if (done) throw new Error('Freehand bridge closed early')
      return JSON.parse(value)
    }
    const until = async (type: string) => {
      for (let count = 0; count < 30; count++) {
        const event = await next()
        if (event.type === type) return event
      }
      throw new Error(`Freehand bridge did not emit ${type}`)
    }
    const send = (frame: unknown) => bridge.stdin.write(`${JSON.stringify(frame)}\n`)
    const deadline = setTimeout(() => bridge.kill('SIGTERM'), 15_000)
    try {
      await expect(detectFreehand(cwd, process.platform)).resolves.toMatchObject({ status: 'ok', version: '0.1.3', signedIn: true })
      send({ type: 'init', cwd, freehandPath: command, model: 'fixture-model', provider: 'openai-chat', apiBase: 'http://localhost:8080/v1', apiKeyEnv: 'TEST_KEY', listModels: true })
      expect(await next()).toEqual({ type: 'ready' })
      expect(await next()).toMatchObject({ type: 'models', output: expect.stringContaining('other/model') })
      const text = '-literal $HOME\nsecond line'
      send({ type: 'prompt', text, effort: 'low' })
      expect(await next()).toMatchObject({ type: 'session', id: session, resumed: false })
      expect(await until('fixture_argv')).toEqual({ type: 'fixture_argv', text, cwd: await realpath(cwd), args: ['-p', '-', '--json', '--model', 'fixture-model', '--effort', 'low', '--provider', 'openai-chat', '--api-base', 'http://localhost:8080/v1', '--api-key-env', 'TEST_KEY'] })
      expect(await next()).toMatchObject({ type: 'result', session })
      send({ type: 'set_options', model: 'other/model', effort: 'high' })
      expect(await next()).toMatchObject({ type: 'options', model: 'other/model', effort: 'high' })
      send({ type: 'prompt', text: 'wait for cancel' })
      expect(await next()).toMatchObject({ type: 'usage_base', usage: { model_calls: 1 } })
      expect(await until('text')).toMatchObject({ delta: 'waiting for cancel' })
      send({ type: 'cancel' })
      expect(await next()).toEqual({ type: 'turn_end', status: 'cancelled' })
      send({ type: 'prompt', text: 'missing result' })
      expect(await until('turn_end')).toEqual({ type: 'turn_end', status: 'error', error: 'fixture exited before returning a result' })
      send({ type: 'prompt', text: 'after cancellation' })
      expect(await until('fixture_argv')).toMatchObject({ args: ['-p', '-', '--json', '--resume', session, '--model', 'other/model', '--effort', 'high', '--provider', 'openai-chat', '--api-base', 'http://localhost:8080/v1', '--api-key-env', 'TEST_KEY'] })
      expect(await next()).toMatchObject({ type: 'result', status: 'replied', session })
    } finally {
      clearTimeout(deadline)
      bridge.stdin.end()
      await closed
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}, 20_000)
