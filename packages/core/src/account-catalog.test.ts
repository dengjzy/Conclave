import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_ACCOUNT, type ChatCatalog } from '@conclave/protocol'
import { ConversationService, type ConversationEvent } from './conversation-service'
import { adapterOf } from './agents'
import { ConversationStore } from './conversation-store'
import { CoreDatabase } from './core-database'
import { ProjectRegistry } from './project-registry'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { antigravity } from './agents/antigravity/antigravity-adapter'
import { AgentAccountStore } from './agent-accounts'
import { agentCliAccess } from './agent-cli-access'

function models(id: string): ChatCatalog {
  return { models: [{ id, label: id, description: null, efforts: [], isDefault: true }] }
}

function pendingCatalog() {
  let finish!: (catalog: ChatCatalog) => void
  const result = new Promise<ChatCatalog>((resolve) => { finish = resolve })
  return { finish, result }
}

const emit = vi.fn<(event: ConversationEvent) => void>()
let root: string
let tasks: CoreDatabase
let store: ConversationStore
let projects: ProjectRegistry
let service: ConversationService
let daemon: ReturnType<typeof fakeChatDaemon>
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'conclave-account-catalog-'))
  const database = path.join(root, 'conclave.db')
  tasks = new CoreDatabase(database); store = new ConversationStore(database); projects = new ProjectRegistry(database)
  daemon = fakeChatDaemon()
  emit.mockClear()
  service = new ConversationService(store, daemon, path.join(root, 'sessions'), emit, projects, new AttachmentStore(path.join(root, 'attachments')), null, path.join(root, 'worktrees'))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); projects.close(); store.close(); tasks.close(); rmSync(root, { recursive: true, force: true }) })

it('merges command, prepared launch and peer CLI environment removals when spawning a conversation', async () => {
  vi.spyOn(antigravity, 'command').mockReturnValue({ command: 'agy', args: [], unsetEnv: ['SSH_CLIENT', 'SSH_CONNECTION'] })
  vi.spyOn(antigravity.launch!, 'prepare').mockResolvedValue({ unsetEnv: ['SSH_CONNECTION', 'SSH_TTY', 'CONCLAVE_HOME'] })
  const chat = await service.create('antigravity', [], false, { deferStart: true })
  service.setPeerCli(chat.id, false)
  const request = vi.spyOn(daemon, 'request').mockRejectedValueOnce(new Error('fixture spawn refused'))
  await expect(service.continue(chat.id)).rejects.toThrow('fixture spawn refused')
  expect(request).toHaveBeenCalledWith('spawnPipe', expect.objectContaining({
    unsetEnv: ['SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY', 'CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID', 'CONCLAVE_BIN', 'CONCLAVE_PEER_TARGETS']
  }))
})

it('probes Antigravity models in the selected account and refreshes them after switching', async () => {
  const adapter = antigravity
  const executor = { command: async () => '', acp: async () => null }
  service.setNativeDeletion({ adapter: () => undefined, executor, home: () => undefined }, async () => {})
  let active = 'a'
  const catalog = vi.spyOn(adapter, 'catalog').mockImplementation(async (_cwd, _executor, env) => ({ models: [{ id: env?.GEMINI_HOME ?? 'default', label: active, description: null, efforts: [], isDefault: true }] }))
  service.setAccounts({ activeOf: () => active, launch: async () => ({ id: active, env: adapter.accounts!.env(path.join(root, active)) }) })
  expect((await service.chatCatalog(adapter.kind))?.models[0]?.id).toBe(path.join(root, 'a'))
  expect(catalog).toHaveBeenCalledWith(path.join(root, 'sessions'), executor, adapter.accounts!.env(path.join(root, 'a')))
  active = 'b'
  service.invalidateCli(adapter.kind)
  expect((await service.chatCatalog(adapter.kind))?.models[0]?.id).toBe(path.join(root, 'b'))
  expect(catalog).toHaveBeenCalledTimes(2)
})

it('does not spawn with an account removed after its home was selected but before skills finished', async () => {
  vi.stubEnv('GEMINI_HOME', path.join(root, 'own-antigravity'))
  vi.spyOn(antigravity.accounts!, 'loginCommand').mockResolvedValue({ command: 'test-login', args: [] })
  vi.spyOn(antigravity.launch!, 'prepare').mockResolvedValue({ command: 'test-antigravity' })
  const changed = vi.fn()
  const accounts = new AgentAccountStore(path.join(root, 'accounts.json'), path.join(root, 'accounts'), {
    signIn: async () => ({ id: 'login', sessionId: 'login-process', cwd: root, title: 'login', createdAt: 0 }),
    waitForExit: async () => 0,
    processes: async () => (await daemon.request('list', {})).sessions,
    accountChanged: changed,
    changed: () => {},
    newId: () => 'work'
  })
  await accounts.load()
  await accounts.add('antigravity', 'Work')
  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith('antigravity', 'work', false))
  await accounts.activate('antigravity', 'work')
  service.setAccounts(accounts)
  let finishSkills: (() => void) | undefined
  const skills = vi.fn(() => new Promise<null>((resolve) => { finishSkills = () => resolve(null) }))
  service.setSkillsProvider(skills)
  const conversation = await service.create('antigravity', [], false, { deferStart: true })
  const spawned = vi.fn()
  const request = daemon.request
  daemon.request = async (method, params) => {
    if (method === 'spawnPipe') { spawned(); throw new Error('unexpected spawnPipe') }
    return request(method, params)
  }
  const starting = service.continue(conversation.id)
  const rejected = expect(starting).rejects.toMatchObject({ reason: 'account-unknown' })
  await vi.waitFor(() => expect(skills).toHaveBeenCalledOnce())
  expect(store.latestStage(conversation.id, 'antigravity')?.account).toBe('work')
  await accounts.remove('antigravity', 'work')
  expect(agentCliAccess.blocked('antigravity')).toBe(false)
  finishSkills?.()
  await rejected
  expect(spawned).not.toHaveBeenCalled()
  expect(existsSync(path.join(root, 'accounts/antigravity/work'))).toBe(true)
  expect(service.stages(conversation.id)).toEqual([])
})

it('ignores a retired Antigravity stage lacking plan mode and re-probes antigravity.catalog', async () => {
  vi.spyOn(antigravity.launch!, 'prepare').mockResolvedValue({ command: 'agy', args: ['acp', '--stdio'] })
  service.setNativeDeletion({ adapter: () => undefined, executor: { command: async () => '', acp: async () => null }, home: () => undefined }, async () => {})
  daemon.deliver = (event) => {
    if (event.event === 'data') service.handleData(event)
    else if (event.event === 'exit') service.handleExit(event.sessionId, event.exitCode)
    else service.handleStderr(event.sessionId, event.data)
  }
  daemon.answerInit = false
  const originalRequest = daemon.request
  let spawnedId = ''
  daemon.request = async (method, params) => {
    const result = await originalRequest(method, params)
    if (method === 'spawnPipe' && result && typeof result === 'object' && 'sessionId' in result && typeof result.sessionId === 'string') {
      spawnedId = result.sessionId
    }
    if (method === 'write' && params && typeof params === 'object' && 'sessionId' in params && 'data' in params && typeof params.sessionId === 'string' && typeof params.data === 'string') {
      const targetId = params.sessionId
      for (const line of params.data.split('\n').filter(Boolean)) {
        const req = JSON.parse(line)
        if (req && typeof req === 'object' && req.method === 'initialize') {
          queueMicrotask(() => daemon.emit(targetId, { id: req.id, result: { protocolVersion: 1, authMethods: [] } }))
        } else if (req && typeof req === 'object' && req.method === 'session/new') {
          queueMicrotask(() => daemon.emit(targetId, {
            id: req.id,
            result: {
              sessionId: 'legacy-session',
              modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] },
              models: { currentModelId: 'stale-legacy-model', availableModels: [{ modelId: 'stale-legacy-model', name: 'Stale Legacy' }] }
            }
          }))
        }
      }
    }
    return result
  }

  const conversation = await service.create('antigravity', [], false)
  await vi.waitFor(() => {
    const stage = service.stages(conversation.id).at(-1)
    const items = stage ? service.stageChatItems(conversation.id, stage.id) : []
    expect(items.some((item) => item.kind === 'state' && item.models.some((m) => m.id === 'stale-legacy-model'))).toBe(true)
  })
  daemon.exit(spawnedId, 0)
  await vi.waitFor(() => expect(service.stages(conversation.id).at(-1)?.endedAt).not.toBeNull())

  // Simulate restart without in-memory catalog cache.
  const reloaded = new ConversationService(store, daemon, path.join(root, 'sessions'), emit, projects, new AttachmentStore(path.join(root, 'attachments')), null, path.join(root, 'worktrees'))
  reloaded.setNativeDeletion({ adapter: () => undefined, executor: { command: async () => '', acp: async () => null }, home: () => undefined }, async () => {})
  const catalogSpy = vi.spyOn(antigravity, 'catalog').mockResolvedValue({
    models: [{ id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', description: null, efforts: ['low', 'high'], isDefault: true }]
  })

  expect(store.savedChatCatalog('antigravity', DEFAULT_ACCOUNT)).toBeNull()
  const fresh = await reloaded.chatCatalog('antigravity')
  expect(catalogSpy).toHaveBeenCalledOnce()
  expect(fresh?.models.map((m) => m.id)).toEqual(['gemini-3.1-pro'])
})

it('serves the persisted catalog on a cold read and shares revalidation with a forced request', async () => {
  const old = models('previous')
  const fresh = models('current')
  store.saveChatCatalog('antigravity', DEFAULT_ACCOUNT, old)
  const pending = pendingCatalog()
  const probe = vi.spyOn(antigravity, 'catalog').mockReturnValue(pending.result)
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(old)
  const refresh = service.chatCatalog('antigravity', { refresh: true })
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(old)
  expect(probe).toHaveBeenCalledOnce()
  expect(emit).not.toHaveBeenCalled()
  pending.finish(fresh)
  await expect(refresh).resolves.toEqual(fresh)
  expect(emit.mock.calls).toEqual([[{ type: 'catalogChanged', agent: 'antigravity', catalog: fresh }]])

  const reopened = new ConversationStore(path.join(root, 'conclave.db'))
  try {
    expect(reopened.savedChatCatalog('antigravity', DEFAULT_ACCOUNT)).toEqual({ catalog: fresh, updatedAt: expect.any(Number) })
  } finally { reopened.close() }
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(fresh)
  expect(probe).toHaveBeenCalledOnce()
  await expect(service.chatCatalog('antigravity', { refresh: true })).resolves.toEqual(fresh)
  expect(probe).toHaveBeenCalledTimes(2)
  expect(emit).toHaveBeenCalledTimes(1)
})

it('retains the last good catalog across refresh errors and empty replies and retries the stale entry', async () => {
  const old = models('known-good')
  const fresh = models('recovered')
  const error = new Error('native-session-timeout')
  const probe = vi.spyOn(antigravity, 'catalog').mockResolvedValueOnce(old)
    .mockRejectedValueOnce(error).mockResolvedValueOnce(null).mockResolvedValue(fresh)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(old)
  service.invalidateCli('antigravity')
  const cached = service.chatCatalog('antigravity')
  const failed = service.chatCatalog('antigravity', { refresh: true })
  await expect(cached).resolves.toEqual(old)
  await expect(failed).resolves.toBeNull()
  expect(warn).toHaveBeenCalledWith('[conclave-core] chat catalog probe failed', 'antigravity', error)
  await expect(service.chatCatalog('antigravity', { refresh: true })).resolves.toBeNull()
  expect(store.savedChatCatalog('antigravity', DEFAULT_ACCOUNT)?.catalog).toEqual(old)
  expect(emit).toHaveBeenCalledTimes(1)
  const stale = service.chatCatalog('antigravity')
  const retry = service.chatCatalog('antigravity', { refresh: true })
  await expect(stale).resolves.toEqual(old)
  await expect(retry).resolves.toEqual(fresh)
  expect(probe).toHaveBeenCalledTimes(4)
  expect(emit).toHaveBeenCalledTimes(2)
})

it('discards a late response after an account switch without publishing it to the new account', async () => {
  let active = 'a'
  service.setAccounts({ activeOf: () => active, launch: async (_agent, id = active) => ({ id, env: { GEMINI_HOME: id } }) })
  const pending = pendingCatalog()
  const probe = vi.spyOn(antigravity, 'catalog').mockReturnValueOnce(pending.result).mockResolvedValue(models('b'))
  const previous = service.chatCatalog('antigravity')
  await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
  active = 'b'
  service.invalidateCli('antigravity')
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(models('b'))
  pending.finish(models('a'))
  await expect(previous).resolves.toBeNull()
  expect(store.savedChatCatalog('antigravity', 'a')).toBeNull()
  expect(store.savedChatCatalog('antigravity', 'b')?.catalog).toEqual(models('b'))
  expect(emit.mock.calls).toEqual([[{ type: 'catalogChanged', agent: 'antigravity', catalog: models('b') }]])
})

it('serializes a re-probe when the same CLI is invalidated during a cold request', async () => {
  const pending = pendingCatalog()
  const probe = vi.spyOn(antigravity, 'catalog').mockReturnValueOnce(pending.result).mockResolvedValue(models('upgraded'))
  const previous = service.chatCatalog('antigravity')
  await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
  service.invalidateCli('antigravity')
  const next = service.chatCatalog('antigravity', { refresh: true })
  expect(probe).toHaveBeenCalledOnce()
  pending.finish(models('outdated'))
  await expect(Promise.all([previous, next])).resolves.toEqual([models('upgraded'), models('upgraded')])
  expect(probe).toHaveBeenCalledTimes(2)
  expect(emit.mock.calls).toEqual([[{ type: 'catalogChanged', agent: 'antigravity', catalog: models('upgraded') }]])
})

it('rejects corrupted catalog rows and recovers them through the normal probe', async () => {
  const insert = tasks.database().prepare('INSERT OR REPLACE INTO agent_catalogs VALUES (?, ?, ?, 0)')
  for (const data of ['{malformed', '{"models":[{"removed":"schema"}]}', '{"models":[]}']) {
    insert.run('antigravity', DEFAULT_ACCOUNT, data)
    expect(store.savedChatCatalog('antigravity', DEFAULT_ACCOUNT)).toBeNull()
  }
  const probe = vi.spyOn(antigravity, 'catalog').mockResolvedValue(models('restored'))
  expect(await service.chatCatalog('antigravity')).toEqual(models('restored'))
  expect(probe).toHaveBeenCalledOnce()
  expect(store.savedChatCatalog('antigravity', DEFAULT_ACCOUNT)?.catalog).toEqual(models('restored'))
})

it('warms two probes at a time across repeated requests, including accounts with saved catalogs', async () => {
  const agents = ['pi', 'grok', 'antigravity'] as const
  const pending = agents.map(() => pendingCatalog())
  const probes = agents.map((agent, index) => {
    store.saveChatCatalog(agent, DEFAULT_ACCOUNT, models('saved'))
    return vi.spyOn(adapterOf(agent), 'catalog').mockReturnValue(pending[index]!.result)
  })
  service.warmCatalogs(agents)
  service.warmCatalogs(agents)
  await vi.waitFor(() => expect(probes.map(probe => probe.mock.calls.length)).toEqual([1, 1, 0]))
  expect(await service.chatCatalog('pi')).toEqual(models('saved'))
  pending[0]!.finish(models('pi'))
  await vi.waitFor(() => expect(probes.map(probe => probe.mock.calls.length)).toEqual([1, 1, 1]))
  pending[1]!.finish(models('grok'))
  pending[2]!.finish(models('antigravity'))
  await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3))
  service.warmCatalogs(agents)
  await expect(Promise.all(agents.map(agent => service.chatCatalog(agent)))).resolves.toEqual(agents.map(models))
  expect(probes.map(probe => probe.mock.calls.length)).toEqual([1, 1, 1])
})

it('drops queued warmups and late writes when Core closes', async () => {
  const pending = pendingCatalog()
  const pi = vi.spyOn(adapterOf('pi'), 'catalog').mockReturnValue(pending.result)
  const grok = vi.spyOn(adapterOf('grok'), 'catalog').mockReturnValue(pending.result)
  const queued = vi.spyOn(antigravity, 'catalog').mockResolvedValue(models('queued'))
  service.warmCatalogs(['pi', 'grok', 'antigravity'])
  await vi.waitFor(() => { expect(pi).toHaveBeenCalledOnce(); expect(grok).toHaveBeenCalledOnce() })
  const waiting = service.chatCatalog('pi', { refresh: true })
  service.closeCatalogs()
  pending.finish(models('late'))
  await expect(waiting).resolves.toBeNull()
  expect(queued).not.toHaveBeenCalled()
  expect(emit).not.toHaveBeenCalled()
  expect(store.savedChatCatalog('pi', DEFAULT_ACCOUNT)).toBeNull()
})

it('notifies peers when switching back to an account whose own catalog stayed unchanged', async () => {
  let active = 'a'
  service.setAccounts({ activeOf: () => active, launch: async (_agent, id = active) => ({ id, env: { GEMINI_HOME: id } }) })
  const probe = vi.spyOn(antigravity, 'catalog').mockImplementation(async (_cwd, _executor, env) => models(env!.GEMINI_HOME!))
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(models('a'))
  active = 'b'
  service.invalidateCli('antigravity')
  await expect(service.chatCatalog('antigravity')).resolves.toEqual(models('b'))
  active = 'a'
  service.invalidateCli('antigravity')
  service.warmCatalogs(['antigravity'])
  await vi.waitFor(() => expect(emit.mock.calls).toEqual(['a', 'b', 'a'].map(id => [
    { type: 'catalogChanged', agent: 'antigravity', catalog: models(id) }
  ])))
  expect(probe).toHaveBeenCalledTimes(3)
  expect(await service.chatCatalog('antigravity')).toEqual(models('a'))
  expect(emit).toHaveBeenCalledTimes(3)
})
