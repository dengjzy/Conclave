import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeSession, NativeSessionExecutor } from '../../native-session'
import { antigravity } from './antigravity-adapter'
import { antigravityAccounts } from './antigravity-account'
import * as runtime from './antigravity-runtime'

const ID = '11111111-1111-4111-8111-111111111111'
let root: string
let own: string
let account: string
beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-antigravity-catalog-')))
  own = path.join(root, '.gemini'); account = path.join(root, 'account')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('GEMINI_HOME', own)
  await antigravityAccounts.prepare(account)
  writeFileSync(path.join(account, 'antigravity-cli', 'antigravity-oauth-token'), '{}')
  vi.spyOn(runtime, 'requireAntigravity').mockResolvedValue('/usr/local/bin/agy')
  vi.spyOn(runtime, 'antigravityCatalogLaunch').mockResolvedValue({ command: '/usr/local/bin/agy', args: [] })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

function prepareChat(home?: string) {
  return antigravity.launch!.prepare(
    { sessionsRoot: root, conversationId: 'conv', stageId: 'stage', planOnly: false },
    undefined,
    {
      providerSessionId: null, resume: false, handoffPath: null, extraProjects: [],
      account: home ? { id: 'managed', env: antigravityAccounts.env(home) } : undefined
    }
  )
}

async function catalogCommand(env: Record<string, string>) {
  const catalog = vi.fn<NonNullable<NativeSessionExecutor['catalog']>>().mockResolvedValue({ models: [] })
  await antigravity.catalog!(root, {
    command: async () => '', acp: async () => null, register: async () => {}, cleanup: async () => {}, catalog
  }, env)
  return catalog.mock.calls[0]?.[1]
}

it.each(['linux', 'darwin'] as const)('uses the default account keyring for chat and catalog on %s', async (platform) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  vi.spyOn(runtime, 'antigravityHomeSignedIn').mockResolvedValue(true)
  vi.spyOn(runtime, 'readAntigravityKeyringToken').mockResolvedValue('keyring-fixture')
  const bus = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/test/bus', XDG_RUNTIME_DIR: '/test/runtime' }
  for (const [key, value] of Object.entries(bus)) vi.stubEnv(key, value)
  const env = { GEMINI_HOME: own + path.sep + '.' }
  const unsetEnv = ['SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY']
  const expected = { command: '/usr/local/bin/agy', args: ['acp', '--stdio'], unsetEnv }
  const desktopEnv = platform === 'linux' ? bus : undefined
  const chat = { ...expected, ...(desktopEnv ? { env: desktopEnv } : {}) }
  expect(await prepareChat()).toEqual(chat)
  expect(await prepareChat(env.GEMINI_HOME)).toEqual(chat)
  expect(await catalogCommand(env)).toEqual({ ...expected, env: { ...env, ...desktopEnv } })
  expect(existsSync(path.join(own, 'antigravity-cli', 'cache', 'antigravity-keyring-unavailable'))).toBe(false)
})

it.each(['managed', 'default'])('keeps SSH variables with a %s account token file', async (kind) => {
  const keyring = vi.spyOn(runtime, 'readAntigravityKeyringToken').mockResolvedValue('keyring-fixture')
  const managed = kind === 'managed'
  if (!managed) writeFileSync(runtime.antigravityCliTokenFile(own), '{}')
  const env = antigravityAccounts.env(managed ? account : own)
  const expected = { command: '/usr/local/bin/agy', args: managed ? ['acp', '--stdio', '--gemini-dir', account] : ['acp', '--stdio'] }
  expect(await prepareChat(managed ? account : undefined)).toEqual(expected)
  expect(await catalogCommand(env)).toEqual({ ...expected, env })
  expect(keyring).not.toHaveBeenCalled()
})

it('keeps SSH variables when the default account has no file or keyring credential', async () => {
  const keyring = vi.spyOn(runtime, 'readAntigravityKeyringToken').mockResolvedValue(null)
  expect(await prepareChat()).toEqual({ command: '/usr/local/bin/agy', args: ['acp', '--stdio'] })
  expect(keyring).toHaveBeenCalledOnce()
})

it('keeps a custom GEMINI_HOME independent from the system keyring', async () => {
  vi.stubEnv('GEMINI_HOME', account)
  const keyring = vi.spyOn(runtime, 'readAntigravityKeyringToken').mockResolvedValue('keyring-fixture')
  const expected = { command: '/usr/local/bin/agy', args: ['acp', '--stdio'] }
  const env = { GEMINI_HOME: account }
  expect(await prepareChat()).toEqual(expected)
  expect(await catalogCommand(env)).toEqual({ ...expected, env })
  expect(keyring).not.toHaveBeenCalled()
})

it.each([false, true])('registers and cleans the daemon probe in its selected account before files are flushed (failure=%s)', async (fail) => {
  const events: string[] = []
  const registered: NativeSession[] = []
  const executor: NativeSessionExecutor = {
    command: async () => { throw new Error('unexpected command') },
    acp: async () => { throw new Error('unexpected ACP cleanup command') },
    catalog: async (_driver, command, cwd, onSession) => {
      events.push('daemon-probe')
      expect(command).toMatchObject({ command: '/usr/local/bin/agy', args: ['acp', '--stdio', '--gemini-dir', account], env: { GEMINI_HOME: account } })
      expect(cwd).toBe(root)
      await onSession?.(ID, 'daemon-probe-session')
      if (fail) throw new Error('probe failed')
      return { models: [] }
    },
    register: async (agent, session, daemonSessionId) => {
      events.push('register')
      expect(agent).toBe('antigravity')
      expect(daemonSessionId).toBe('daemon-probe-session')
      expect(session).toMatchObject({ id: ID, root: path.join(own, 'antigravity-cli'), artifacts: [{ root: path.join(account, 'antigravity-cli', 'brain'), locator: path.join(account, 'antigravity-cli', 'brain', ID) }] })
      registered.push(session)
    },
    cleanup: async (agent, session) => {
      events.push('cleanup')
      expect(agent).toBe('antigravity')
      expect(session).toBe(registered[0])
    }
  }
  const result = antigravity.catalog?.(root, executor, antigravityAccounts.env(account))
  if (fail) await expect(result).rejects.toThrow('probe failed')
  else await expect(result).resolves.toEqual({ models: [] })
  expect(events).toEqual(['daemon-probe', 'register', 'cleanup'])
  expect(existsSync(path.join(own, 'antigravity-cli', 'conversations', `${ID}.db`))).toBe(false)
})

it('does not start a catalog probe without the daemon ownership and cleanup capabilities', async () => {
  const catalog = vi.fn(async () => ({ models: [] }))
  const partial = { command: async () => '', acp: async () => null, catalog }
  expect(await antigravity.catalog?.(root, undefined, antigravityAccounts.env(account))).toBeNull()
  expect(await antigravity.catalog?.(root, partial, antigravityAccounts.env(account))).toBeNull()
  expect(catalog).not.toHaveBeenCalled()
  expect(runtime.requireAntigravity).not.toHaveBeenCalled()
  expect(runtime.antigravityCatalogLaunch).not.toHaveBeenCalled()
})

it('starts durable cleanup before delivering models and keeps the result when that cleanup later fails', async () => {
  vi.mocked(runtime.antigravityCatalogLaunch).mockResolvedValue({ command: '/agy', args: ['--include-default-customizations=false'] })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let failCleanup: (error: Error) => void = () => {}
  const cleanup = vi.fn(() => new Promise<void>((_resolve, reject) => { failCleanup = reject }))
  const executor: NativeSessionExecutor = {
    command: async () => '', acp: async () => null, register: async () => {}, cleanup,
    catalog: async (_driver, command, _cwd, onSession, timeoutMs) => {
      expect(command.args).toEqual(['acp', '--stdio', '--gemini-dir', account, '--include-default-customizations=false'])
      expect(timeoutMs).toBe(45_000)
      await onSession?.(ID, 'daemon-probe-session')
      return { models: [{ id: 'live', label: 'Live', description: null, isDefault: true, efforts: [] }] }
    }
  }
  const catalog = await antigravity.catalog?.(root, executor, antigravityAccounts.env(account))
  expect(catalog?.models[0]?.id).toBe('live')
  expect(cleanup).toHaveBeenCalledOnce()
  const busy = new Error('SQLITE_BUSY')
  failCleanup(busy)
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('catalog'), busy))
})

it('keeps the probe error if activating the cleanup job also throws', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const probeError = new Error('session failed')
  const activationError = new Error('SQLITE_BUSY')
  const executor: NativeSessionExecutor = {
    command: async () => '', acp: async () => null, register: async () => {},
    catalog: async (_driver, _command, _cwd, onSession) => { await onSession?.(ID, 'daemon-probe-session'); throw probeError },
    cleanup: () => { throw activationError }
  }
  await expect(antigravity.catalog?.(root, executor, antigravityAccounts.env(account))).rejects.toBe(probeError)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('catalog'), activationError)
})
