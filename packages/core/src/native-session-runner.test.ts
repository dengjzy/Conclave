import { runtimeLaunchEnv } from './runtime-path'
import { describe, expect, it, vi } from 'vitest'
import { daemonSchemas, type DaemonEvent, type DaemonMethod, type DaemonParams, type SessionInfo } from '@conclave/protocol/node'
import type { SessionHost } from './daemon-client'
import { NativeSessionRunner } from './native-session-runner'
import { AcpDriver } from './agents/acp/acp-driver'
import { kimiDialect } from './agents/kimi/kimi-dialect'

function daemon(options: { capability?: boolean; silent?: boolean; unanswered?: string; error?: string; stubborn?: boolean; kill?: (force: boolean, finish: () => void) => void; releaseError?: Error; commandOutput?: string; commandCode?: number; duplicate?: boolean; catalog?: boolean } = {}) {
  const listeners = new Set<(event: DaemonEvent) => void>()
  const calls: string[] = [], methods: string[] = []
  let output = '', exited = false, code = 0
  const emit = (event: DaemonEvent) => listeners.forEach((listener) => listener(event))
  const print = (frame: unknown) => {
    const data = `${JSON.stringify(frame)}\n`, offset = output.length
    output += data
    emit({ event: 'data', sessionId: 'cleanup', data, offset })
  }
  const info = (): SessionInfo & { buffer: string; bufferStart: number; endOffset: number; stderr: string } => ({ sessionId: 'cleanup', io: 'pipe', exited, exitCode: exited ? code : null, buffer: output, bufferStart: 0, endOffset: output.length, stderr: '' })
  const host: SessionHost = {
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async request<M extends DaemonMethod>(method: M, raw: DaemonParams<M>) {
      calls.push(method)
      let result: unknown = { ok: true }
      if (method === 'spawnPipe') {
        result = { sessionId: 'cleanup' }
        if (options.commandOutput !== undefined) { output = options.commandOutput; exited = true; code = options.commandCode ?? 0 }
      } else if (method === 'attach') {
        result = info()
        if (options.duplicate && output) emit({ event: 'data', sessionId: 'cleanup', data: output, offset: 0 })
      } else if (method === 'write') {
        const { data } = daemonSchemas.write.params.parse(raw)
        const frame = JSON.parse(data)
        methods.push(frame.method ?? '')
        if (!options.silent && frame.method !== options.unanswered) queueMicrotask(() => {
          if (frame.method === 'initialize') print({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: options.capability === false ? {} : { delete: {} } } } })
          else if (options.catalog && frame.method === 'session/new') print({ id: frame.id, result: { sessionId: '00000001-0000-4000-8000-000000000000', configOptions: [{ id: 'model', category: 'model', name: 'Model', currentValue: 'fake', type: 'select', options: [{ value: 'fake', name: 'Fake' }] }] } })
          else if (options.error) print({ id: frame.id, error: { code: -32602, message: options.error } })
          else print({ id: frame.id, result: {} })
        })
      } else if (method === 'kill') {
        const { force } = daemonSchemas.kill.params.parse(raw)
        const finish = () => { exited = true; code = 143; emit({ event: 'exit', sessionId: 'cleanup', exitCode: code }) }
        if (options.kill) options.kill(Boolean(force), finish)
        else if (!options.stubborn || force) finish()
      } else if (method === 'release' && options.releaseError) throw options.releaseError
      return daemonSchemas[method].result.parse(result)
    }
  }
  return { host, calls, methods, listeners }
}

const launch = { command: 'fake-agent', args: ['acp'] }

describe('daemon-managed native session cleanup', () => {
  it('forwards environment removals to spawnPipe and omits an empty list', async () => {
    const fake = daemon({ commandOutput: '' })
    const request = vi.spyOn(fake.host, 'request')
    const runner = new NativeSessionRunner(fake.host)
    const params = { ...launch, cwd: '/project', env: await runtimeLaunchEnv() }
    await runner.command({ ...launch, unsetEnv: ['SSH_CLIENT', 'SSH_TTY'] }, '/project')
    expect(request.mock.calls[0]).toStrictEqual(['spawnPipe', { ...params, unsetEnv: ['SSH_CLIENT', 'SSH_TTY'] }])
    request.mockClear()
    await runner.command({ ...launch, unsetEnv: [] }, '/project')
    expect(request.mock.calls[0]).toStrictEqual(['spawnPipe', params])
  })

  it('deletes over ACP without opening or resuming a model session and releases the process', async () => {
    const fake = daemon()
    await new NativeSessionRunner(fake.host).acp(launch, '/project', 'session/delete', { sessionId: 'native' })
    expect(fake.methods).toEqual(['initialize', 'session/delete'])
    expect(fake.calls).toContain('kill')
    expect(fake.calls.at(-1)).toBe('release')
    expect(fake.listeners.size).toBe(0)
  })

  it('refuses a CLI that does not advertise delete, preserves RPC errors, and stops both processes', async () => {
    const unsupported = daemon({ capability: false })
    await expect(new NativeSessionRunner(unsupported.host).acp(launch, '/project', 'session/delete', {})).rejects.toMatchObject({ reason: 'native-session-delete-unsupported' })
    expect(unsupported.methods).toEqual(['initialize'])
    expect(unsupported.calls.at(-1)).toBe('release')
    const failed = daemon({ error: 'session locked' })
    await expect(new NativeSessionRunner(failed.host).acp(launch, '/project', 'session/delete', {})).rejects.toMatchObject({ code: -32602, message: 'session locked' })
    expect(failed.listeners.size).toBe(0)
  })

  it('times out and escalates a process that ignores termination', async () => {
    const fake = daemon({ silent: true, stubborn: true })
    await expect(new NativeSessionRunner(fake.host, 5, 5).acp(launch, '/project', 'session/delete', {})).rejects.toMatchObject({ reason: 'native-session-timeout' })
    expect(fake.calls.filter((method) => method === 'kill')).toHaveLength(2)
    expect(fake.listeners.size).toBe(0)
  })

  it('waits for the daemon exit after force kill before verifying the snapshot', async () => {
    const fake = daemon({ kill: (force, finish) => { if (force) setTimeout(finish, 1) } })
    await new NativeSessionRunner(fake.host, 1000, 20).acp(launch, '/project', 'session/delete', {})
    expect(fake.calls.slice(-4)).toEqual(['kill', 'kill', 'attach', 'release'])
    expect(fake.listeners.size).toBe(0)
  })

  it('uses the daemon for model probes and refuses to create one without a durable cleanup handler', async () => {
    const unsupported = daemon({ catalog: true })
    const driver = new AcpDriver(kimiDialect, 'catalog', { cwd: '/project', extraDirs: [], resume: null })
    expect(await new NativeSessionRunner(unsupported.host).catalog(driver, launch, '/project')).toBeNull()
    expect(unsupported.calls).toEqual([])
    const fake = daemon({ catalog: true })
    const runner = new NativeSessionRunner(fake.host, undefined, undefined, async () => {}, async () => {})
    let registered = false
    const catalog = await runner.catalog(driver, launch, '/project', async (id, daemonId) => {
      expect(id).toBe('00000001-0000-4000-8000-000000000000')
      expect(daemonId).toBe('cleanup')
      registered = true
    })
    expect(registered).toBe(true)
    expect(catalog?.models[0]?.id).toBe('fake')
    expect(fake.methods).toContain('session/new')
    expect(fake.methods).not.toContain('session/prompt')
    await vi.waitFor(() => expect(fake.calls.at(-1)).toBe('release'))
  })

  it('delivers the registered catalog while a stubborn process is stopping and reports its eventual stop failure', async () => {
    const fake = daemon({ catalog: true, kill: () => {} })
    const runner = new NativeSessionRunner(fake.host, 1000, 10, async () => {}, async () => {})
    const driver = new AcpDriver(kimiDialect, 'catalog', { cwd: '/project', extraDirs: [], resume: null })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const register = vi.fn(async () => {})
    try {
      const catalog = await runner.catalog(driver, launch, '/project', register)
      expect(register).toHaveBeenCalledWith('00000001-0000-4000-8000-000000000000', 'cleanup')
      expect(catalog?.models[0]?.id).toBe('fake')
      expect(fake.calls.filter((method) => method === 'kill')).toHaveLength(1)
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('catalog'), expect.objectContaining({ reason: 'native-session-stop-failed' })))
      expect(fake.calls.filter((method) => method === 'kill')).toHaveLength(2)
      expect(fake.listeners.size).toBe(0)
    } finally { warn.mockRestore() }
  })

  it('respects the catalog-specific timeout and propagates an ACP startup refusal immediately', async () => {
    const driver = () => new AcpDriver(kimiDialect, 'catalog', { cwd: '/project', extraDirs: [], resume: null })
    const silent = daemon({ silent: true })
    await expect(new NativeSessionRunner(silent.host, 30_000, 10, async () => {}, async () => {}).catalog(driver(), launch, '/project', undefined, 10))
      .rejects.toMatchObject({ reason: 'native-session-timeout' })
    expect(silent.listeners.size).toBe(0)
    const refused = daemon({ error: 'sign in required' })
    await expect(new NativeSessionRunner(refused.host, 30_000, 10, async () => {}, async () => {}).catalog(driver(), launch, '/project'))
      .rejects.toThrow('sign in required')
    expect(refused.listeners.size).toBe(0)
  })

  it('logs a background release failure without losing the catalog', async () => {
    const error = new Error('daemon disconnected')
    const fake = daemon({ catalog: true, releaseError: error })
    const runner = new NativeSessionRunner(fake.host, 1000, 10, async () => {}, async () => {})
    const driver = new AcpDriver(kimiDialect, 'catalog', { cwd: '/project', extraDirs: [], resume: null })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect((await runner.catalog(driver, launch, '/project'))?.models[0]?.id).toBe('fake')
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('catalog'), error))
      expect(fake.listeners.size).toBe(0)
    } finally { warn.mockRestore() }
  })

  it('waits for model details but delivers the catalog even with an unrelated request pending', async () => {
    const fake = daemon({ catalog: true, unanswered: 'fixture/status' })
    const dialect = {
      ...kimiDialect, models: {
        method: 'fixture/models',
        parse: () => [{ value: 'fake', name: 'Fake', configOptions: [
          { id: 'level', name: 'Level', category: 'thought_level', currentValue: 'ultra', options: [{ value: 'ultra', name: 'Ultra' }] }
        ] }]
      }
    }
    const driver = new AcpDriver(dialect, 'catalog', { cwd: '/project', extraDirs: [], resume: null })
    const due = driver.due.bind(driver)
    let asked = false
    vi.spyOn(driver, 'due').mockImplementation(() => {
      const frames = due()
      if (driver.providerSessionId() && !asked) {
        asked = true
        frames.push({ id: 'extra', method: 'fixture/status' })
      }
      return frames
    })
    const runner = new NativeSessionRunner(fake.host, 300, 10, async () => {}, async () => {})
    const registered = vi.fn(async () => {})
    const catalog = await runner.catalog(driver, launch, '/project', registered)
    expect(catalog?.models[0]?.efforts).toEqual(['ultra'])
    expect(fake.methods).toEqual(['initialize', 'session/new', 'fixture/models', 'fixture/status'])
    expect(registered).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(fake.calls.at(-1)).toBe('release'))
  })

  it('handles a command that exited before attach, without duplicating buffered output', async () => {
    const fake = daemon({ commandOutput: 'deleted\n', duplicate: true })
    expect(await new NativeSessionRunner(fake.host).command(launch, '/project')).toBe('deleted\n')
    expect(fake.calls).toEqual(['spawnPipe', 'attach', 'release'])
    const failed = daemon({ commandOutput: '', commandCode: 1 })
    await expect(new NativeSessionRunner(failed.host).command(launch, '/project')).rejects.toMatchObject({ reason: 'native-session-command-failed' })
  })
})
