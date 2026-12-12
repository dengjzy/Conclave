import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { historicalStageRoute, markHistoricallyRouted, retiredProviderId, retiredProviderReason } from '../test/historical-provider-rows'
import { ConversationService, type ConversationEvent } from './conversation-service'
import { HistoricalConversationStore as ConversationStore } from '../test/legacy-conversation-fixture'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { pngBytes } from './image-fixtures'
import { ProjectRegistry } from './project-registry'
import { NodeRegistry } from './node-registry'
import { CoreDatabase } from './core-database'
import { SpaceStore } from './space-store'
import { WorkflowSpaceInput, type AgentKind } from '@conclave/protocol'
import { adapterOf } from './agents'
import { resolveCommand } from '@conclave/protocol/node'
import { pathEnvKey } from './runtime-path'
import { GitFavoriteStore } from './git-favorite-store'
import { CheckpointStore } from './checkpoint-store'
import { GitService } from './git-service'

// The store an image a message names is looked up in; made on the way in.
function attachmentsAt(root: string): AttachmentStore {
  const dir = path.join(root, 'attachments')
  mkdirSync(dir, { recursive: true })
  return new AttachmentStore(dir)
}

describe('ConversationService', () => {
  let root: string
  let tasks: CoreDatabase
  let store: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let service: ConversationService

  function serve(emit: (event: ConversationEvent) => void = () => {}, worktrees: string | null = path.join(root, 'worktrees')): ConversationService {
    const next = new ConversationService(store, daemon, path.join(root, 'sessions'), emit, projects, attachmentsAt(root), null, worktrees)
    daemon.deliver = (event) => {
      if (event.event === 'data') next.handleData(event)
      else if (event.event === 'exit') next.handleExit(event.sessionId, event.exitCode)
      else next.handleStderr(event.sessionId, event.data)
    }
    return next
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const sessionArg = (args: readonly string[]) => args[args.indexOf('--session-id') + 1]

  // Answers the next Codex start like app-server: the handshake, then the thread it asks for.
  async function codexOpens<T>(starting: Promise<T>, thread = 'thread-1'): Promise<T> {
    const sessionId = `pipe-${daemon.spawns.length + 1}`
    const asked = (method: string) => daemon.written(sessionId).some((frame) => JSON.stringify(frame).includes(`"method":"${method}"`))
    while (!asked('initialize')) await settle()
    daemon.emit(sessionId, { id: 'conclave-init', result: {} })
    while (!asked('thread/start') && !asked('thread/resume')) await settle()
    daemon.emit(sessionId, { id: 'conclave-thread', result: { thread: { id: thread } } })
    return starting
  }

  // A message as the conversation's latest stage records one.
  function say(conversationId: string, role: 'user' | 'assistant', text: string): void {
    const stage = service.stages(conversationId).at(-1)!
    store.addMessage({ conversationId, stageId: stage.id, role, agent: stage.agent, text, eventKey: randomUUID(), complete: true })
  }

  // The handoff file the agent of this session was told to read first.
  const handoffFile = (sessionId: string) =>
    readFileSync(/移交文件 (\S+?)，/.exec(JSON.stringify(daemon.written(sessionId)))?.[1] ?? '', 'utf8')

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'conclave-conversation-'))
    const database = path.join(root, 'conclave.db')
    tasks = new CoreDatabase(database)
    new NodeRegistry(tasks.database())
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    daemon = fakeChatDaemon()
    service = serve()
  })

  afterEach(() => {
    projects.close()
    store.close()
    tasks.close()
    rmSync(root, { recursive: true, force: true })
  })

  it.each(['gemini'] as const)('refuses unsupported read-only %s starts before persisting or spawning', async (agent) => {
    await expect(service.create(agent, [], true, { readOnly: true, deferStart: true }))
      .rejects.toMatchObject({ reason: 'read-only-unsupported' })
    expect(store.list()).toEqual([])
    await expect(service.create(agent, [root], true, { readOnly: true })).rejects.toMatchObject({ reason: 'read-only-unsupported' })
    expect(service.listAll()).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('allows antigravity read-only starts with deferStart', async () => {
    const conversation = await service.create('antigravity', [], true, { permissionMode: 'ask', readOnly: true, deferStart: true })
    expect(conversation.agent).toBe('antigravity')
    expect(conversation.workspaceReadOnly).toBe(true)
    expect(store.chatOptions(conversation.id).permissionMode).toBe('ask')
  })

  it.each([true, false])('launches a bare agent from a user bin under restricted PATH (peer CLI %s)', async (peerCli) => {
    const key = pathEnvKey(process.env)
    const bin = path.join(root, 'package-bin')
    const custom = path.join(root, 'agent-bin')
    const shim = path.join(root, 'bin')
    const fixture = 'conclave-path-fixture'
    const executable = path.join(bin, process.platform === 'win32' ? `${fixture}.exe` : fixture)
    mkdirSync(bin)
    writeFileSync(executable, '', { mode: 0o755 })
    vi.stubEnv(key, path.dirname(process.execPath))
    vi.stubEnv('PNPM_HOME', bin)
    const command = vi.spyOn(adapterOf('claude'), 'command').mockReturnValue({ command: fixture, args: [], env: { [key]: custom } })
    try {
      expect(resolveCommand(fixture, root, process.env)).toBeNull()
      const chat = await service.create('claude', [root], false, { deferStart: true })
      service.setPeerCli(chat.id, peerCli)
      await service.continue(chat.id)
      const launch = daemon.spawns.at(-1)!
      expect(resolveCommand(launch.command, launch.cwd, launch.env)).toBe(executable)
      const dirs = launch.env[key]!.split(path.delimiter)
      expect(dirs[0]).toBe(custom)
      expect(dirs.filter(dir => dir === bin)).toHaveLength(1)
      expect(dirs.filter(dir => dir === shim)).toHaveLength(peerCli ? 1 : 0)
      if (peerCli) expect(dirs.at(-1)).toBe(shim)
    } finally {
      command.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('launches its agents with the user MCP servers the conversation picked', async () => {
    const handed: (readonly string[] | null | undefined)[] = []
    service.setUserMcpProvider((_agent, _readOnly, selected) => { handed.push(selected); return [] })
    const conversation = await service.create('claude', [], true, { mcpServers: ['docs'], deferStart: true })
    expect(conversation.mcpServers).toEqual(['docs'])
    await service.continue(conversation.id, false)
    expect(handed).toEqual([['docs']])
  })

  it('records launch metadata before spawn, not the files or MCP credentials, across reopen', async () => {
    const secret = 'CONTEXT_SECRET_THAT_MUST_NOT_PERSIST'
    const extra = path.join(root, 'extra')
    const bundle = path.join(root, 'bundle')
    const skillDir = path.join(bundle, 'skills', 'review')
    mkdirSync(extra)
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(path.join(root, 'AGENTS.md'), `项目 ${secret}`)
    writeFileSync(path.join(skillDir, 'SKILL.md'), `Skill ${secret}`)
    service.setSkillsProvider(async () => ({ bundle: { dir: bundle, skills: [{ repo: 'repo', skill: 'review' }] } }))
    service.setUserMcpProvider(() => [{ name: 'docs', type: 'stdio', command: 'node', args: [], env: { TOKEN: secret } }])
    const chat = await service.create('claude', [root, extra], false, { deferStart: true })
    expect(service.contextReceipt(chat.id)).toBeNull()
    const request = daemon.request
    daemon.request = async (method, params) => {
      if (method === 'spawnPipe') expect(store.contextReceipt(chat.id)?.items).toContainEqual({ source: 'user-mcp', label: 'docs', delivery: 'mcp', load: 'unverified', bytes: 0 })
      return request(method, params)
    }
    await service.continue(chat.id)
    const stage = service.stages(chat.id).at(-1)!
    const receipt = service.contextReceipt(chat.id)
    expect(receipt).toMatchObject({ conversationId: chat.id, stageId: stage.id, agent: 'claude' })
    const file = `项目 ${secret}`
    expect(receipt?.items).toEqual(expect.arrayContaining([
      { source: 'project-instructions', label: 'AGENTS.md', delivery: 'file', load: 'unverified', bytes: Buffer.byteLength(file), sha256: createHash('sha256').update(file).digest('hex').slice(0, 12) },
      expect.objectContaining({ source: 'peer-cli', delivery: 'inline', load: 'delivered' }),
      expect.objectContaining({ source: 'extra-dir', label: 'extra', delivery: 'inline', load: 'delivered' }),
      expect.objectContaining({ source: 'skill', label: 'review', delivery: 'file', load: 'delivered' }),
      { source: 'user-mcp', label: 'docs', delivery: 'mcp', load: 'delivered', bytes: 0 }
    ]))
    expect(receipt?.items.some(item => item.label === 'CLAUDE.md')).toBe(false)
    const saved = tasks.database().prepare('SELECT context_receipt_json FROM conversation_stages WHERE id = ?').get(stage.id)
    expect(saved?.context_receipt_json).toBe(JSON.stringify(receipt))
    expect(saved?.context_receipt_json).not.toContain(secret)
    writeFileSync(path.join(root, 'AGENTS.md'), 'changed after launch')
    const reopened = new ConversationStore(path.join(root, 'conclave.db'))
    try {
      expect(reopened.contextReceipt(chat.id, stage.id)).toEqual(receipt)
      const other = store.create('claude', root, [root], randomUUID())
      expect(reopened.contextReceipt(other.id, stage.id)).toBeNull()
      const next = store.startStage(chat.id, 'claude', null, 0)
      expect(reopened.contextReceipt(chat.id)).toBeNull()
      expect(reopened.contextReceipt(chat.id, stage.id)).toEqual(receipt)
      store.deleteStage(next.id)
      expect(reopened.contextReceipt(chat.id)).toEqual(receipt)
    } finally { reopened.close() }
  })

  it('drops the receipt with its stage if spawning fails', async () => {
    const chat = await service.create('claude', [root], false, { deferStart: true })
    const request = daemon.request
    let failedStage: string | undefined
    daemon.request = async (method, params) => {
      if (method === 'spawnPipe') {
        failedStage = store.contextReceipt(chat.id)?.stageId
        throw new Error('spawn failed')
      }
      return request(method, params)
    }
    await expect(service.continue(chat.id)).rejects.toThrow('spawn failed')
    expect(failedStage).toBeTypeOf('string')
    expect(service.stages(chat.id)).toEqual([])
    expect(service.contextReceipt(chat.id, failedStage)).toBeNull()
  })

  it('refuses to resume a legacy unsupported read-only conversation', async () => {
    const legacy = store.create('gemini', root, [root], randomUUID())
    store.setWorkspaceReadOnly(legacy.id, true)
    store.setChatOptions(legacy.id, { permissionMode: 'bypass', allowBypass: true })
    await expect(service.continue(legacy.id, true)).rejects.toMatchObject({ reason: 'read-only-unsupported' })
    expect(daemon.spawns).toEqual([])
    expect(service.stages(legacy.id)).toEqual([])
  })

  it('refuses a read-only handoff before stopping the current agent', async () => {
    const current = await service.create('claude', [], true, { readOnly: true })
    expect(store.chatOptions(current.id).allowBypass).toBe(false)
    await expect(service.handoff(current.id, 'gemini', '', true, true))
      .rejects.toMatchObject({ reason: 'read-only-unsupported' })
    expect(service.get(current.id).sessionId).toBe(current.sessionId)
    expect(daemon.spawns).toHaveLength(1)
    expect(daemon.killed).toEqual([])
  })

  it('reads live settings for a fresh conversation without starting or changing the source', async () => {
    const extra = path.join(root, 'extra')
    mkdirSync(extra)
    const source = await service.create('claude', [root, extra])
    await service.send(source.id, 'old context')
    await settle()
    await service.setOption(source.id, 'permissionMode', 'plan')
    await settle()
    const state = service.stageChatItems(source.id, service.stages(source.id).at(-1)!.id).findLast((item) => item.kind === 'state')
    if (!state) throw new Error('expected a live chat state')
    const before = service.get(source.id)
    const messages = service.messages(source.id)
    const spawns = daemon.spawns.length
    expect(service.configuration(source.id)).toEqual({
      agent: 'claude', projectPaths: before.projectPaths, modelProvider: null,
      permissionMode: state.permissionMode, model: state.model, effort: state.effort
    })
    expect(service.configuration(source.id).projectPaths).not.toBe(before.projectPaths)
    expect(service.get(source.id)).toEqual(before)
    expect(service.messages(source.id)).toEqual(messages)
    expect(service.list()).toHaveLength(1)
    expect(daemon.spawns).toHaveLength(spawns)
  })

  it('copies stopped settings after a restart without reviving the previous model effort', async () => {
    const source = await service.create('claude', [])
    await service.stop(source.id)
    await service.setOption(source.id, 'model', 'sonnet')
    await service.setOption(source.id, 'effort', 'high')
    await service.setOption(source.id, 'permissionMode', 'plan')
    expect(service.configuration(source.id)).toEqual({ agent: 'claude', projectPaths: [], modelProvider: null, permissionMode: 'plan', model: 'sonnet', effort: 'high' })
    await service.setOption(source.id, 'model', 'haiku')
    service = serve()
    expect(service.configuration(source.id)).toEqual({ agent: 'claude', projectPaths: [], modelProvider: null, permissionMode: 'plan', model: 'haiku', effort: null })
  })

  it('copies deferred settings and keeps a new conversation free of history and ownership', async () => {
    await service.create('claude', [])
    const source = await service.create('claude', [root], true, { deferStart: true, model: 'sonnet', effort: 'high', permissionMode: 'plan' })
    service.rename(source.id, 'original title')
    const configuration = service.configuration(source.id)
    expect(configuration).toEqual({ agent: 'claude', projectPaths: [realpathSync(root)], modelProvider: null, model: 'sonnet', effort: 'high', permissionMode: 'plan' })
    const created = await service.create(configuration.agent, configuration.projectPaths, true, {
      deferStart: true, model: configuration.model ?? undefined, effort: configuration.effort ?? undefined, permissionMode: configuration.permissionMode ?? undefined
    })
    expect(created).toMatchObject({ workspacePath: source.workspacePath, projectPaths: source.projectPaths, sessionId: null, chatOptions: source.chatOptions })
    expect(created.id).not.toBe(source.id)
    expect(created.title).not.toBe('original title')
    expect(service.messages(created.id)).toEqual([])
    expect(service.stages(created.id)).toEqual([])
    expect(created.forkedFromId).toBeNull()
  })

  it('creates a deferred helper in the parent workspace, with a locked title and asking by default', async () => {
    const parent = await service.create('claude', [], true, { deferStart: true })
    const helper = await service.create('claude', ['/ignored'], undefined, { helperOf: parent.id, deferStart: true })
    expect(helper).toMatchObject({ helperOf: parent.id, title: '小助手', titleLocked: true,
      workspacePath: parent.workspacePath, projectPaths: parent.projectPaths, sessionId: null,
      chatOptions: { permissionMode: 'ask' } })
    expect(store.chatOptions(helper.id).allowBypass).toBe(false)
    expect(daemon.spawns).toHaveLength(0)
    expect(service.helper(parent.id)?.id).toBe(helper.id)
    const reopened = new ConversationStore(path.join(root, 'conclave.db'))
    expect(reopened.helper(parent.id)?.id).toBe(helper.id)
    reopened.close()
    expect(() => service.rename(helper.id, 'renamed')).toThrow()
    await expect(service.respond(helper.id, 'request', { decision: 'allowForSession' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.continue(helper.id, true)
    expect(store.chatOptions(helper.id).allowBypass).toBe(true)
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('ask')
  })

  it('starts a helper in the mode picked for it, any but plan, and keeps one picked since', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true, permissionMode: 'acceptEdits' })
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('acceptEdits')
    await service.setOption(helper.id, 'permissionMode', 'ask')
    expect(service.get(helper.id).chatOptions?.permissionMode).toBe('ask')
    await service.setOption(helper.id, 'permissionMode', 'acceptEdits')
    await expect(service.setOption(helper.id, 'permissionMode', 'plan')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(helper.id, 'permissionMode', 'readOnly')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    const other = await service.create('claude', [], false, { deferStart: true })
    await expect(service.create('claude', [], false, { helperOf: other.id, deferStart: true, permissionMode: 'plan' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.stages(helper.id)).toEqual([])
    await service.continue(helper.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
    expect(daemon.spawns.at(-1)?.args).not.toContain('--allow-dangerously-skip-permissions')
    // No such request is open: what matters is that the mode is not what turns it down.
    await expect(service.respond(helper.id, 'request', { decision: 'allow', mode: 'acceptEdits' })).rejects.not.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.respond(helper.id, 'request', { decision: 'allow', mode: 'plan' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
  })

  it('starts a helper allowed to bypass with nothing asked', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], true, { helperOf: parent.id, deferStart: true, permissionMode: 'bypass' })
    expect(store.chatOptions(helper.id).allowBypass).toBe(true)
    await service.continue(helper.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions']))
  })

  it('tells a normal start what the peer CLI reaches, and a helper nothing', async () => {
    service.setPeerInventory(() => ({
      localAgents: ['codex'],
      onlineNodes: [{ id: 'gpu-1', label: 'Build box' }]
    }))
    const note = (args: readonly string[] | undefined) => {
      const at = args?.indexOf('--append-system-prompt') ?? -1
      return at < 0 ? null : args?.[at + 1] ?? null
    }
    const parent = await service.create('claude', [])
    expect(note(daemon.spawns.at(-1)?.args))
      .toContain('Local agents: codex; online remote nodes: Build box (gpu-1). Run conclave agents --all-nodes to refresh.')
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    await service.continue(helper.id)
    // A helper serves the Line it belongs to; it does not hand work on to others.
    expect(note(daemon.spawns.at(-1)?.args)).toBeNull()
    expect(service.get(helper.id).helperOf).toBe(parent.id)
  })

  it('lets a deferred helper choose its model and effort before its first stage', async () => {
    // Started, so the models come from its stage rather than from a claude CLI on this machine.
    const parent = await service.create('claude', [])
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true, model: 'haiku' })
    await service.setOption(helper.id, 'model', 'sonnet')
    await service.setOption(helper.id, 'effort', 'high')
    expect(service.get(helper.id).chatOptions).toMatchObject({ permissionMode: 'ask', model: 'sonnet', effort: 'high' })
    await expect(service.setOption(helper.id, 'model', 'unknown')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.setOption(helper.id, 'model', 'haiku')
    expect(service.get(helper.id).chatOptions).toMatchObject({ model: 'haiku', effort: null })
    expect(service.stages(helper.id)).toEqual([])
  })

  it.each(['delete', 'archive'] as const)('does not create an orphan helper while its parent is being %s', async (action) => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const creating = service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const retiring = action === 'delete' ? service.delete(parent.id) : service.setArchived(parent.id, true)
    await expect(creating).rejects.toMatchObject({ reason: 'invalid-params' })
    await retiring
    expect(store.helper(parent.id)).toBeNull()
  })

  it('takes the current parent workspace if it moves while helper creation validates', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const creating = service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const worktree = path.join(root, 'worktree')
    mkdirSync(worktree)
    store.moveWorkspace(parent.id, worktree, [worktree])
    expect(await creating).toMatchObject({ workspacePath: worktree, projectPaths: [worktree] })
  })

  it('inherits a conversation worktree and projects, then deletes its helper with the parent', async () => {
    const workspace = path.join(root, 'task-worktree')
    mkdirSync(workspace)
    const parent = store.create('claude', workspace, [workspace, root])
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    expect(helper.workspacePath).toBe(parent.workspacePath)
    expect(helper.projectPaths).toEqual(parent.projectPaths)
    await service.delete(parent.id)
    expect(store.get(helper.id)).toBeNull()
    expect(store.get(parent.id)).toBeNull()
    expect(existsSync(workspace)).toBe(true)
  })

  it('takes the Lines a deleted Line spawned with conclave line, leaving its bridges', async () => {
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    const parent = store.create('claude', root, [root])
    const child = await service.create('claude', [], false, { origin: { source: 'conclave://line', externalId: parent.id }, deferStart: true })
    const grandchild = await service.create('claude', [], false, { origin: { source: 'conclave://line', externalId: child.id }, deferStart: true })
    const bridge = await service.create('claude', [], false, { origin: { source: 'conclave://inbox', externalId: parent.id }, deferStart: true })
    const started = await service.continue(child.id)
    events.length = 0
    await service.delete(parent.id)
    expect([store.get(parent.id), store.get(child.id), store.get(grandchild.id)]).toEqual([null, null, null])
    expect(store.get(bridge.id)).not.toBeNull()
    expect(daemon.killed.map((entry) => entry.sessionId)).toContain(started.sessionId)
    const deleted = events.flatMap((event) => event.type === 'deleted' ? [event.id] : [])
    expect(new Set(deleted)).toEqual(new Set([parent.id, child.id, grandchild.id]))
  })

  it('rejects missing, nested, group, squad, routine and archived helper parents', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const group = store.create('claude', root, [root], undefined, {}, null, null, { id: randomUUID(), title: 'Member' })
    const routine = store.create('claude', root, [root], undefined, {}, null, { id: randomUUID(), title: 'Routine' })
    const squad = store.create('claude', root, [root])
    store.setSquad(squad.id, randomUUID(), false)
    const archived = await service.create('claude', [], false, { deferStart: true })
    await service.setArchived(archived.id, true)
    for (const id of [randomUUID(), helper.id, group.id, squad.id, routine.id, archived.id]) {
      await expect(service.create('claude', [], false, { helperOf: id, deferStart: true })).rejects.toThrow()
    }
  })

  it('allows only one helper even when created concurrently, and allows a new one after clearing', async () => {
    const parent = await service.create('claude', [], false, { deferStart: true })
    const results = await Promise.allSettled([
      service.create('claude', [], false, { helperOf: parent.id, deferStart: true }),
      service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    const helper = service.helper(parent.id)!
    await service.delete(helper.id)
    const next = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    expect(next.id).not.toBe(helper.id)
    expect(store.get(parent.id)).not.toBeNull()
  })

  it('keeps helpers out of lists and search, but includes them in git and capacity accounting', async () => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    store.startStage(parent.id, 'claude', null, 0)
    store.startStage(helper.id, 'claude', null, 0)
    say(parent.id, 'user', 'needle in main')
    say(helper.id, 'user', 'needle in helper')
    expect(service.list(true, true).map((conversation) => conversation.id)).toEqual([parent.id])
    expect(service.listAll().map((conversation) => conversation.id)).toContain(helper.id)
    expect(service.search('needle')).toEqual([{ conversationId: parent.id, snippet: 'needle in main' }])
    service.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => {})
    await service.continue(helper.id)
    expect(service.capacityAvailable('claude')).toBe(false)
    await expect(service.continue(parent.id)).rejects.toMatchObject({ reason: 'agent-capacity' })
  })

  it.each(['delete', 'archive'] as const)('removes the helper when its parent is %s, leaving project files', async (action) => {
    const parent = await service.create('claude', [root], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    const file = path.join(root, 'keep.txt')
    writeFileSync(file, 'keep')
    await service.continue(helper.id)
    if (action === 'delete') await service.delete(parent.id)
    else await service.setArchived(parent.id, true)
    expect(store.get(helper.id)).toBeNull()
    if (action === 'archive') {
      expect(service.helper(parent.id)).toBeNull()
      await service.setArchived(parent.id, false)
      expect((await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })).helperOf).toBe(parent.id)
    }
    expect(readFileSync(file, 'utf8')).toBe('keep')
    expect(daemon.killed).toHaveLength(1)
  })

  it('does not start or send an agent turn while Git holds its repository', async () => {
    const created = await service.create('claude', [], false, { deferStart: true })
    service.setGitGuard(async () => { throw new Error('Git is busy') })
    await expect(service.continue(created.id)).rejects.toThrow('Git is busy')
    expect(daemon.spawns).toHaveLength(0)
    expect(service.get(created.id).starting).toBe(false)
    await expect(service.send(created.id, 'start')).rejects.toThrow('Git is busy')
    expect(service.isGitPending(created.id)).toBe(false)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('commits and pushes only a conversation project, while its agent is idle', async () => {
    const repo = path.join(root, 'app')
    const remote = path.join(root, 'origin.git')
    execFileSync('git', ['init', '--bare', '-q', remote])
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Conclave Test'])
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'conclave@example.com'])
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', remote])
    writeFileSync(path.join(repo, 'note.txt'), 'hello\n')
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [repo])
    const project = created.projectPaths[0]!
    await service.send(created.id, 'still going')
    await settle()

    await expect(service.commitPush(created.id, project, 'feat: add note')).rejects.toMatchObject({ reason: 'chat-busy' })
    // The turn ends.
    echo(created.sessionId!, 'still going')
    await settle()
    await expect(service.commitPush(created.id, root, 'feat: add note')).rejects.toMatchObject({ reason: 'repo-not-found' })
    const result = await service.commitPush(created.id, project, 'feat: add note')

    expect(result).toMatchObject({ branch: 'main', upstream: 'origin/main' })
    expect(store.projectAnchor(created.id, project)?.anchorCommit).toBe(result.commit)
    expect(execFileSync('git', ['-C', remote, 'log', '-1', '--format=%s', 'refs/heads/main'], { encoding: 'utf8' }).trim()).toBe('feat: add note')
  })

  const runGit = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
  function graphRepo(name: string): string {
    const dir = path.join(root, name)
    runGit(root, 'init', '-q', '-b', 'main', dir)
    runGit(dir, 'config', 'user.name', 'Graph Test')
    runGit(dir, 'config', 'user.email', 'graph@example.com')
    runGit(dir, 'commit', '-q', '--allow-empty', '-m', 'base')
    return realpathSync(dir)
  }

  it('moves only the target anchor and change baseline when two idle lines share a checkout', async () => {
    const project = graphRepo('shared')
    const start = runGit(project, 'rev-parse', 'HEAD')
    const old = await service.create('claude', [project], undefined, { deferStart: true })
    const current = await service.create('claude', [project], undefined, { deferStart: true })
    runGit(project, 'switch', '-qc', 'topic')
    writeFileSync(path.join(project, 'feature.txt'), 'feature\n')
    runGit(project, 'add', '.')
    runGit(project, 'commit', '-qm', 'topic')
    const topic = runGit(project, 'rev-parse', 'HEAD')
    runGit(project, 'switch', '-q', 'main')
    const favorites = new GitFavoriteStore(path.join(root, 'conclave.db'))
    try {
      const git = new GitService({ branches: () => [], inUse: () => false }, service, favorites)
      const target = { kind: 'conversation' as const, id: current.id, project }
      await git.execute(target, { kind: 'switch', ref: 'refs/heads/topic' })
      expect(store.projectStarts(old.id)[project]).toBe(start)
      expect(store.projectStarts(current.id)[project]).toBe(topic)
      expect(store.projectAnchor(current.id, project)).toMatchObject({ startCommit: start, anchorCommit: topic, anchorPatchId: expect.any(String) })
      expect(store.projectAnchor(old.id, project)?.anchorCommit).toBe(start)
      writeFileSync(path.join(project, 'failed-push.txt'), 'committed locally\n')
      await expect(git.execute(target, { kind: 'commit', message: 'local', push: true })).rejects.toMatchObject({ reason: 'git-push-after-commit-failed' })
      const localCommit = runGit(project, 'rev-parse', 'HEAD')
      service = serve()
      expect(await service.branches(old.id, true)).toMatchObject([{ branch: 'topic', resolvedCommit: start }])
      expect(await service.branches(current.id, true)).toMatchObject([{ startCommit: start, anchorCommit: localCommit, resolvedCommit: localCommit }])
    } finally { favorites.close() }
  })

  it('keeps graph reads in the main repository after its last line loses its worktree', async () => {
    const repo = graphRepo('retired')
    const main = await service.create('claude', [repo], undefined, { deferStart: true })
    const created = await service.create('claude', [repo], undefined, { worktree: true, deferStart: true })
    const project = created.projectPaths[0]!
    const ref = runGit(project, 'symbolic-ref', 'HEAD')
    const base = runGit(project, 'rev-parse', 'HEAD')
    const legacy = store.create('claude', project, [project], randomUUID(), { [project]: base })
    expect(await service.branches(legacy.id, true)).toMatchObject([{ checkoutExists: true, startCommit: base }])
    writeFileSync(path.join(project, 'session.txt'), 'worktree change\n')
    const { commit } = await service.commit(created.id, project, 'worktree change')
    runGit(repo, 'commit', '--allow-empty', '-qm', 'main diverged')
    const favorites = new GitFavoriteStore(path.join(root, 'conclave.db'))
    try {
      const git = new GitService({ branches: () => [], inUse: () => false }, service, favorites)
      await git.execute({ kind: 'conversation', id: main.id, project: repo }, { kind: 'merge', ref })
      expect(store.projectAnchor(created.id, project)?.mergedCommit).toBe(runGit(repo, 'rev-parse', 'HEAD'))
      runGit(repo, 'worktree', 'remove', project)
      runGit(repo, 'branch', '-d', ref.slice('refs/heads/'.length))
      service = serve()
      expect(await service.branches(created.id, true)).toMatchObject([{
        repository: repo, checkoutExists: false, isWorktree: true, anchorCommit: commit, resolvedCommit: commit, anchorSource: 'anchor'
      }])
      expect(await service.branches(legacy.id, true)).toMatchObject([{ repository: repo, checkoutExists: false, resolvedCommit: base }])
      const target = { kind: 'conversation' as const, id: created.id, project }
      const only = new GitService({ branches: () => [], inUse: () => false }, service, favorites)
      expect(await only.status(target)).toMatchObject({ directory: repo, git: true, branch: 'main' })
      expect((await only.history(target, 'all', 0, '')).commits.map(item => item.sha)).toContain(commit)
      const detail = await only.detail(target, commit)
      expect(detail.files.map(file => file.path)).toEqual(['session.txt'])
      expect((await only.diff(target, detail.parent, commit, 'session.txt')).diff).toContain('+worktree change')
      expect(await only.containing(target, commit)).toContainEqual({ name: 'main', remote: false })
      await expect(only.execute(target, { kind: 'create', name: 'no-fallback', ref: 'HEAD', checkout: true })).rejects.toMatchObject({ reason: 'repo-not-git' })
      expect(runGit(repo, 'branch', '--show-current')).toBe('main')
      runGit(root, 'init', '-q', '-b', 'replacement', project)
      expect(await only.status(target)).toMatchObject({ directory: repo, branch: 'main' })
      await expect(service.createBranch(created.id, project, 'unrelated')).rejects.toMatchObject({ reason: 'repo-not-git' })
      await expect(only.execute(target, { kind: 'commit', message: 'unrelated', push: false })).rejects.toMatchObject({ reason: 'repo-not-git' })
      expect(runGit(project, 'branch', '--show-current')).toBe('replacement')
    } finally { favorites.close() }
  }, 60_000)

  it('records each project’s actual HEAD at turn completion and keeps checkpoint snapshots separate', async () => {
    const projects = ['app', 'lib'].map(graphRepo)
    const anchored = new Promise<void>((resolve) => {
      service = serve(event => { if (event.type === 'gitChanged') resolve() })
    })
    service.setCheckpoints(new CheckpointStore(tasks.database()))
    const created = await service.create('claude', projects)
    const heads = projects.map(project => {
      writeFileSync(path.join(project, 'commit.txt'), 'completed work\n')
      runGit(project, 'add', '.')
      runGit(project, 'commit', '-qm', 'work')
      writeFileSync(path.join(project, 'unstaged.txt'), 'dirty checkpoint')
      return runGit(project, 'rev-parse', 'HEAD')
    })
    await service.send(created.id, 'finish turn')
    await anchored
    expect(service.checkpoints(created.id)).toHaveLength(1)
    expect(service.checkpoints(created.id)[0]?.commit).not.toBe(heads[0])
    expect(projects.map(project => store.projectAnchor(created.id, project)?.anchorCommit)).toEqual(heads)
    expect(projects.map(project => store.projectAnchor(created.id, project)?.rangePatchId)).toEqual([expect.any(String), expect.any(String)])
  })

  it('creates a conversation before its agent handshake and keeps the chosen mode for launch', async () => {
    const created = await service.create('codex', [], false, { permissionMode: 'plan', deferStart: true })
    expect(created.sessionId).toBeNull()
    expect(created.chatOptions?.permissionMode).toBe('plan')
    expect(store.get(created.id)).not.toBeNull()
    expect(daemon.spawns).toHaveLength(0)
    expect(service.stages(created.id)).toHaveLength(0)

    let ready = false
    const starting = service.continue(created.id).then((conversation) => { ready = true; return conversation })
    await vi.waitFor(() => expect(daemon.spawns).toHaveLength(1))
    expect(ready).toBe(false)
    expect(service.get(created.id).sessionId).toBe('pipe-1')
    expect(service.get(created.id).starting).toBe(true)
    daemon.emit('pipe-1', { id: 'conclave-init', result: {} })
    await settle()
    daemon.emit('pipe-1', { id: 'conclave-thread', result: { thread: { id: 'new-thread' } } })
    await expect(starting).resolves.toMatchObject({ id: created.id, sessionId: 'pipe-1', starting: false })
    expect(service.get(created.id).starting).toBe(false)
  })

  it('keeps a deferred conversation after launch fails and sends a retried message once', async () => {
    const created = await service.create('claude', [], false, { permissionMode: 'plan', deferStart: true })
    daemon.answerInit = false
    const starting = service.continue(created.id)
    const failed = expect(starting).rejects.toThrow()
    await vi.waitFor(() => expect(service.get(created.id).sessionId).toBe('pipe-1'))
    daemon.exit('pipe-1', 1)
    await failed
    expect(service.get(created.id)).toMatchObject({ sessionId: null, starting: false, chatOptions: { permissionMode: 'plan' } })

    daemon.answerInit = true
    const continued = await service.continue(created.id)
    daemon.reply = () => {}
    const ref = randomUUID()
    await service.send(created.id, 'first message', [], false, false, ref)
    await service.send(created.id, 'first message', [], false, false, ref)
    expect(daemon.written(continued.sessionId!).filter((frame) => JSON.stringify(frame).includes('first message'))).toHaveLength(1)
    expect(service.chatPage(created.id).items.filter((item) => item.kind === 'user')).toHaveLength(1)
    await service.stop(created.id)
    service = serve()
    const resumed = await service.continue(created.id)
    await service.send(created.id, 'first message', [], false, false, ref)
    expect(daemon.written(resumed.sessionId!).filter((frame) => JSON.stringify(frame).includes('first message'))).toHaveLength(0)
  })

  it('creates a deferred Cursor conversation without starting or checking its CLI', async () => {
    const created = await service.create('cursor', [], false, { deferStart: true })
    expect(created).toMatchObject({ agent: 'cursor', sessionId: null })
    expect(daemon.spawns).toHaveLength(0)
  })

  it('starts in a persistent isolated workspace and restores its native conversation', async () => {
    const created = await service.create('claude', [])
    expect(created.workspacePath).toBe(path.join(root, 'sessions', created.id, 'workspace'))
    expect(daemon.spawns[0]).toMatchObject({ command: 'claude', cwd: created.workspacePath })
    const providerId = service.stages(created.id)[0]?.providerSessionId
    expect(sessionArg(daemon.spawns[0]!.args)).toBe(providerId)
    // An agent already up is left as it is.
    await service.continue(created.id)
    expect(daemon.spawns).toHaveLength(1)
    await service.send(created.id, 'Hello')
    await settle()
    await service.stop(created.id)
    await service.continue(created.id)
    expect(daemon.spawns[1]?.args).toEqual(expect.arrayContaining(['--resume', providerId]))
  })

  it('limits live agents by machine and provider, then admits a new one after a process exits', async () => {
    let released = 0
    service.setCapacity({ maxConcurrentAgents: 2, agentConcurrency: { claude: 1, codex: 2 } }, () => { released++ })
    const claude = await service.create('claude', [])
    const codex = await codexOpens(service.create('codex', []))
    expect(service.capacityAvailable('claude')).toBe(false)
    expect(service.capacityAvailable('codex')).toBe(false)
    await expect(service.create('claude', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    await expect(service.create('codex', [])).rejects.toMatchObject({ reason: 'agent-capacity' })
    expect(daemon.spawns).toHaveLength(2)

    daemon.exit(claude.sessionId!, 0)
    expect(released).toBeGreaterThan(0)
    expect(service.capacityAvailable('claude')).toBe(true)
    expect(service.capacityAvailable('codex')).toBe(true)
    await codexOpens(service.create('codex', []), 'thread-2')
    expect(daemon.spawns).toHaveLength(3)
    expect(service.get(codex.id).sessionId).toBe(codex.sessionId)
  })

  it('counts persisted live sessions while core reconnects to the daemon', async () => {
    const first = await service.create('claude', [])
    const recovered = serve()
    recovered.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => {})
    expect(recovered.capacityAvailable('claude')).toBe(false)
    await recovered.reconcile((await daemon.request('list', {})).sessions)
    expect(recovered.capacityAvailable('claude')).toBe(false)
    daemon.exit(first.sessionId!, 0)
    expect(recovered.capacityAvailable('claude')).toBe(true)
  })

  it('uses the first of multiple projects as cwd and grants every extra directory to both agents', async () => {
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    mkdirSync(first)
    mkdirSync(second)
    const created = await service.create('claude', [first, second])
    expect(created.projectPaths).toEqual([realpathSync(first), realpathSync(second)])
    expect(daemon.spawns[0]).toMatchObject({ cwd: realpathSync(first) })
    expect(daemon.spawns[0]?.args).toEqual(expect.arrayContaining(['--add-dir', realpathSync(second)]))
    expect(existsSync(path.join(root, 'sessions', created.id, 'workspace'))).toBe(false)
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', false))
    expect(daemon.spawns[1]).toMatchObject({ command: 'codex', cwd: realpathSync(first) })
    // Codex is given them with each turn, the handoff's first.
    expect(daemon.written(codex.sessionId!).find((frame) => JSON.stringify(frame).includes('turn/start')))
      .toMatchObject({ params: { sandboxPolicy: { writableRoots: [realpathSync(second)] } } })
    await expect(service.create('codex', [first, first])).rejects.toThrow('duplicate-project')
  })

  it.each([true, false])('preserves explicit roots and MCP scope on workflow launch (readOnly=%s)', async (readOnly) => {
    const ref = path.join(root, 'reference')
    mkdirSync(ref)
    const scopes: boolean[] = []
    service.setUserMcpProvider((_agent, restricted) => { scopes.push(restricted); return [] })
    const started = await service.create('claude', [root], true, { readOnly, referencePaths: [ref], mcpServers: [] })
    const saved = service.get(started.id)
    expect(saved.projectPaths).toEqual([realpathSync(root)])
    expect(saved.workspacePath).toBe(realpathSync(root))
    expect(Boolean(saved.workspaceReadOnly)).toBe(readOnly)
    expect(saved.referencePaths).toEqual([ref])
    expect(saved.mcpServers).toEqual([])
    expect(saved.sessionId).toBeTruthy()
    expect(scopes).toEqual([readOnly])
    const args = daemon.spawns.at(-1)!.args
    expect(args).not.toContain('--add-dir')
    // Only the peer CLI note: the reference folder is fenced by tools, never announced as a note.
    const note = args[args.indexOf('--append-system-prompt') + 1]
    expect(note).toContain('You can delegate work to other agents or nodes using the conclave CLI')
    expect(note).not.toContain(ref)
    expect(args[args.indexOf('--allowedTools') + 1]).toContain(`Read(/${ref}/**)`)
    expect(args[args.indexOf('--disallowedTools') + 1]).toContain(`Edit(/${ref}/**)`)
    expect(args.includes('--allow-dangerously-skip-permissions')).toBe(!readOnly)
    const other = await service.create('claude', [root])
    expect(other.id).not.toBe(started.id)
    expect(other.referencePaths ?? []).toEqual([])
    expect(daemon.spawns.at(-1)?.args).not.toContainEqual(expect.stringContaining(ref))
  })

  it('works in a worktree of each project on a branch of its own, leaving the projects as they were', async () => {
    const repo = (name: string) => {
      const dir = path.join(root, name)
      execFileSync('git', ['init', '-q', '-b', 'main', dir])
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
      return dir
    }
    const app = repo('app')
    const lib = repo('lib')
    writeFileSync(path.join(app, 'draft.md'), 'stays here\n')
    const created = await service.create('claude', [app, lib], undefined, { worktree: true })
    const shortId = created.id.slice(0, 8)
    const laidOut = [path.join(root, 'worktrees', shortId, 'app'), path.join(root, 'worktrees', shortId, 'lib')].map((dir) => realpathSync(dir))
    expect(created.projectPaths).toEqual(laidOut)
    expect(daemon.spawns[0]).toMatchObject({ cwd: laidOut[0] })
    expect((await service.branches(created.id)).map((head) => head.branch)).toEqual([`conclave/${shortId}`, `conclave/${shortId}`])
    expect(existsSync(path.join(laidOut[0]!, 'draft.md'))).toBe(false)
    expect(execFileSync('git', ['-C', app, 'branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe('main')
    // The recent list keeps the projects as picked, not their worktrees.
    expect([...projects.recent()].sort()).toEqual([app, lib])
    const configuration = service.configuration(created.id)
    const fresh = await service.create(configuration.agent, configuration.projectPaths, undefined, { deferStart: true })
    expect(fresh.projectPaths).toEqual(laidOut)
    expect((await service.branches(fresh.id)).map((head) => head.branch)).toEqual([`conclave/${shortId}`, `conclave/${shortId}`])
    expect(readdirSync(path.join(root, 'worktrees'))).toEqual([shortId])
  })

  it('starts on the branch picked: a worktree from it, or the project switched to it', async () => {
    const app = path.join(root, 'app')
    const git = (...args: string[]) => execFileSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('switch', '-q', '-c', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'on feature')
    git('switch', '-q', 'main')
    expect(await service.projectBranchOptions(app)).toMatchObject({ branch: 'main', refs: expect.arrayContaining(['refs/heads/main', 'refs/heads/feature']) })

    // In a worktree, the conversation's branch starts from the one picked; the project stays put.
    const worked = await service.create('claude', [app], undefined, { worktree: true, branch: 'refs/heads/feature' })
    const branch = `conclave/${worked.id.slice(0, 8)}`
    expect(git('log', '-1', '--format=%s', branch)).toBe('on feature')
    expect(git('branch', '--show-current')).toBe('main')

    // In the project, it is switched to the branch first; with tracked changes it is not, and
    // nothing is made.
    const switched = await service.create('claude', [app], undefined, { branch: 'refs/heads/feature' })
    expect(switched.projectPaths).toEqual([realpathSync(app)])
    expect(git('branch', '--show-current')).toBe('feature')
    writeFileSync(path.join(app, 'tracked.md'), 'one\n')
    git('add', 'tracked.md')
    git('commit', '-q', '-m', 'track')
    writeFileSync(path.join(app, 'tracked.md'), 'changed\n')
    const before = service.list().length
    await expect(service.create('claude', [app], undefined, { branch: 'refs/heads/main' })).rejects.toMatchObject({ reason: 'uncommitted-changes' })
    expect(service.list()).toHaveLength(before)
    expect(git('branch', '--show-current')).toBe('feature')
  })

  it('lays no worktree out unless every project is a git repo', async () => {
    const plain = path.join(root, 'plain')
    mkdirSync(plain)
    writeFileSync(path.join(plain, 'notes'), 'user work')
    await expect(service.create('claude', [plain], undefined, { worktree: true })).rejects.toMatchObject({ reason: 'worktree-not-git', message: expect.stringContaining('Choose a Git checkout') })
    await expect(service.create('claude', [], undefined, { worktree: true })).rejects.toMatchObject({ reason: 'missing-repo' })
    expect(existsSync(path.join(root, 'worktrees'))).toBe(false)
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
    expect(readdirSync(plain)).toEqual(['notes'])
  })

  it('rejects failed Git worktree creation before changing or starting in the main checkout', async () => {
    const app = path.join(root, 'unborn')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    writeFileSync(path.join(app, 'notes'), 'user work')
    const status = () => execFileSync('git', ['-C', app, 'status', '--porcelain=v2', '--branch'], { encoding: 'utf8' })
    const before = status()
    const id = randomUUID()
    await expect(service.create('claude', [app], undefined, { worktree: true }, id)).rejects.toMatchObject({
      reason: 'worktree-failed', message: expect.stringContaining('choose another project and retry')
    })
    expect(status()).toBe(before)
    expect(readFileSync(path.join(app, 'notes'), 'utf8')).toBe('user work')
    expect(readdirSync(path.join(root, 'worktrees'))).toEqual([])
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('refuses worktree isolation when this Core cannot lay it out', async () => {
    service = serve(undefined, null)
    await expect(service.create('claude', [root], undefined, { worktree: true })).rejects.toMatchObject({
      reason: 'worktree-unavailable', message: expect.stringContaining('Choose a node')
    })
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('keeps the same-checkout Git lock for in-place starts and sends', async () => {
    const app = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', app])
    const favorites = new GitFavoriteStore(path.join(root, 'conclave.db'))
    try {
      const git = new GitService({ branches: () => [], inUse: () => false }, service, favorites)
      service.setGitGuard((dirs) => git.guardAgent(dirs))
      service.setGitPreparation((dirs, run) => git.withRepositories(dirs, run))
      const created = await service.create('claude', [app], undefined, { deferStart: true })
      await git.withRepositoryLock([app], async () => {
        await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'git-busy' })
        expect(daemon.spawns).toEqual([])
      })
      const running = await service.continue(created.id)
      expect(daemon.spawns[0]?.cwd).toBe(realpathSync(app))
      await git.withRepositoryLock([app], async () => {
        await expect(service.send(running.id, 'write in place')).rejects.toMatchObject({ reason: 'git-busy' })
      })
      expect(service.messages(running.id)).toEqual([])
    } finally { favorites.close() }
  })

  it('adds its projects to the recent list tasks pick from, but not the managed workspace', async () => {
    const project = path.join(root, 'project')
    mkdirSync(project)
    await service.create('claude', [])
    expect(projects.recent()).toEqual([])
    await service.create('claude', [project])
    expect(projects.recent()).toEqual([project])
  })

  it('pins and unpins a conversation without counting it as activity, but not a task\'s', () => {
    const events: ConversationEvent[] = []
    service = serve((event) => events.push(event))
    const created = store.create('claude', root, [root])
    const pinned = service.setPinned(created.id, true)
    expect(pinned.pinnedAt).toEqual(expect.any(Number))
    expect(pinned.updatedAt).toBe(created.updatedAt)
    expect(events).toEqual([{ type: 'changed', conversation: pinned }])
    expect(service.setPinned(created.id, true).pinnedAt).toBe(pinned.pinnedAt)
    expect(events).toHaveLength(1)
    expect(service.setPinned(created.id, false).pinnedAt).toBeNull()

    const task = store.create('claude', root, [root], randomUUID(), {}, { id: randomUUID(), title: 'Task' })
    expect(() => service.setPinned(task.id, true)).toThrow(expect.objectContaining({ reason: 'task-conversation' }))
  })

  it('archives an idle conversation read-only, letting its agent go, and takes it out to go on', async () => {
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [root])
    await service.send(created.id, 'still going')
    await settle()
    await expect(service.setArchived(created.id, true)).rejects.toMatchObject({ reason: 'chat-busy' })
    echo(created.sessionId!, 'still going')
    await settle()

    const archived = await service.setArchived(created.id, true)
    expect(archived).toMatchObject({ archivedAt: expect.any(Number), sessionId: null, updatedAt: service.get(created.id).updatedAt })
    await expect(service.send(created.id, 'more')).rejects.toMatchObject({ reason: 'conversation-archived' })
    await expect(service.continue(created.id)).rejects.toMatchObject({ reason: 'conversation-archived' })

    expect((await service.setArchived(created.id, false)).archivedAt).toBeNull()
    daemon.reply = echo
    expect((await service.continue(created.id)).sessionId).not.toBeNull()
    await service.send(created.id, 'more')
    const task = store.create('claude', root, [root], randomUUID(), {}, { id: randomUUID(), title: 'Task' })
    await expect(service.setArchived(task.id, true)).rejects.toMatchObject({ reason: 'task-conversation' })
  })

  it('passes only unseen messages on a return handoff, which resumes the first agent under the title the user gave', async () => {
    const created = await service.create('claude', [root])
    const [first] = service.stages(created.id)
    await service.send(created.id, 'Build an API')
    await settle()
    service.rename(created.id, 'Custom')
    const codex = await codexOpens(service.handoff(created.id, 'codex', 'Please review', false))
    expect(daemon.spawns.at(-1)?.cwd).toBe(realpathSync(root))
    const initial = handoffFile(codex.sessionId!)
    expect(initial).toContain('Build an API')
    expect(initial).toContain('Please review')
    say(created.id, 'user', 'Verify tests')
    say(created.id, 'assistant', 'Tests pass')

    const back = await service.handoff(created.id, 'claude', '', true)
    const delta = handoffFile(back.sessionId!)
    expect(delta).toContain('Verify tests')
    expect(delta).not.toContain('Build an API')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', first!.providerSessionId]))
    expect(service.get(created.id)).toMatchObject({ title: 'Custom', titleLocked: true })
  })

  it('starts Claude afresh, with the whole conversation, when the session id it picked was never saved', async () => {
    const created = await codexOpens(service.create('codex', [root]))
    say(created.id, 'user', 'Fix the build')
    // Claude goes before it saves anything of its session.
    daemon.reply = () => {}
    const handed = await service.handoff(created.id, 'claude', '', true)
    const unsaved = service.stages(created.id)[1]!.providerSessionId
    daemon.exit(handed.sessionId!, 1)
    const continued = await service.continue(created.id)
    const args = daemon.spawns.at(-1)?.args ?? []
    expect(args).not.toContain('--resume')
    expect(sessionArg(args)).not.toBe(unsaved)
    expect(handoffFile(continued.sessionId!)).toContain('Fix the build')
  })

  it('remembers where each project stood when the conversation started, and diffs only its projects', async () => {
    const repo = path.join(root, 'app')
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
    git('commit', '-q', '--allow-empty', '-m', 'before')
    const created = await service.create('claude', [repo])
    git('commit', '-q', '--allow-empty', '-m', 'during')
    writeFileSync(path.join(repo, 'notes.md'), 'draft\n')
    const [changes] = await service.changes(created.id)
    expect(changes?.commits?.map((commit) => commit.subject)).toEqual(['during'])
    expect(changes?.files.map((file) => file.path)).toEqual(['notes.md'])
    expect((await service.diff(created.id, created.projectPaths[0] ?? '', 'notes.md')).diff).toContain('+draft')
    await expect(service.diff(created.id, root, 'notes.md')).rejects.toMatchObject({ reason: 'repo-not-found' })
  })

  it('reports how the agent last stopped: exited, stopped, or never ended', async () => {
    const created = await service.create('claude', [root])
    expect(created.lastExit).toBeNull()
    daemon.exit(created.sessionId!, 0)
    expect(service.get(created.id).lastExit).toMatchObject({ code: 0 })
    const resumed = await service.continue(created.id)
    expect(resumed.lastExit).toMatchObject({ code: 0 })
    daemon.exit(resumed.sessionId!, 1)
    expect(service.get(created.id).lastExit).toMatchObject({ code: 1 })
    await service.continue(created.id)
    expect((await service.stop(created.id)).lastExit).toMatchObject({ code: null })
  })

  it('finds conversations by message text, once each, with the latest match', async () => {
    const first = await service.create('claude', [root])
    const second = await service.create('claude', [root])
    say(first.id, 'user', 'Fix the Login redirect')
    say(first.id, 'assistant', 'The login page now redirects home')
    say(second.id, 'user', '整理这周的周报')
    expect(service.search('LOGIN')).toEqual([{ conversationId: first.id, snippet: 'The login page now redirects home' }])
    expect(service.search('周报')).toEqual([{ conversationId: second.id, snippet: '整理这周的周报' }])
    expect(service.search('nothing like it')).toEqual([])
  })

  it('keeps a task\'s conversation out of the free list and their search', async () => {
    const free = await service.create('claude', [root])
    const owner = { id: randomUUID(), title: 'Chat me' }
    const own = store.create('claude', root, [root], undefined, {}, { id: owner.id, title: owner.title })
    store.startStage(own.id, 'claude', null, 0)
    say(free.id, 'user', 'Fix the login page')
    say(own.id, 'user', 'Fix the login form')
    expect(service.list().map((conversation) => conversation.id)).toEqual([free.id])
    expect(service.list(false).map((conversation) => conversation.id)).toEqual([free.id])
    expect(service.list(true).map((conversation) => conversation.id).sort()).toEqual([free.id, own.id].sort())
    expect(service.search('login').map((hit) => hit.conversationId)).toEqual([free.id])
    expect(service.get(own.id).taskId).toBe(owner.id)
  })

  it('deletes a conversation with its agent and files, but keeps the workspace Conclave made for it', async () => {
    const created = await service.create('claude', [])
    await service.send(created.id, 'Hello')
    await settle()
    const directory = path.join(root, 'sessions', created.id)
    await service.delete(created.id)
    expect(daemon.killed).toEqual([{ sessionId: created.sessionId, force: false }])
    expect(existsSync(created.workspacePath)).toBe(true)
    expect(readdirSync(directory)).toEqual(['workspace'])
    expect(service.list()).toEqual([])
  })

  it('runs Claude over stream-json and keeps its messages', async () => {
    const announced: unknown[] = []
    service = serve((event) => { if (event.type === 'changed') announced.push(event.conversation.chat) })
    const created = await service.create('claude', [])
    // Clients hear that the agent is ready, not only that the conversation exists.
    expect(announced.at(-1)).toEqual({ turn: 'idle' })
    expect(created).toMatchObject({ chat: { turn: 'idle' } })
    const args = daemon.spawns[0]?.args ?? []
    expect(args).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--session-id']))
    expect(args).not.toContain('--settings')

    await service.send(created.id, 'Refactor the parser')
    await settle()
    expect(service.messages(created.id).map((message) => [message.role, message.text]))
      .toEqual([['user', 'Refactor the parser'], ['assistant', 'echo: Refactor the parser']])
    expect(service.get(created.id).title).toBe('Refactor the parser')
    expect(service.chatPage(created.id).items.map((item) => item.kind).filter((kind) => kind !== 'state')).toEqual(['user', 'assistant', 'turn'])
  })

  it('names completed rounds only after their messages are saved, and preserves manual renaming', async () => {
    const prompts: string[] = []
    service.setTitleNaming('latest')
    service.setTitleGenerator(async (_conversation, prompt) => { prompts.push(prompt); return `主题 ${prompts.length}` })
    const created = await service.create('claude', [])
    await service.send(created.id, 'Refactor the parser')
    await settle()
    expect(prompts[0]).toContain('Refactor the parser')
    expect(prompts[0]).toContain('echo: Refactor the parser')
    expect(service.get(created.id)).toMatchObject({ title: '主题 1', titleLocked: false })
    await service.send(created.id, 'Check the API')
    await settle()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Check the API')
    expect(prompts[1]).not.toContain('Refactor the parser')
    service.rename(created.id, '我的会话')
    await service.send(created.id, 'One more change')
    await settle()
    expect(prompts).toHaveLength(2)
    expect(service.get(created.id)).toMatchObject({ title: '我的会话', titleLocked: true })
  })

  it('shows a Claude chat\'s suggested next message while it is idle, as long as the settings want one', async () => {
    service.setPromptSuggestions(true)
    const echo = daemon.reply
    daemon.reply = (sessionId, text) => {
      echo(sessionId, text)
      daemon.emit(sessionId, { type: 'prompt_suggestion', suggestion: 'run the tests', uuid: 'u-1', session_id: 's-1' })
    }
    const created = await service.create('claude', [])
    expect(daemon.writes.map((write) => write.frame)).toContainEqual(expect.objectContaining({ request: { subtype: 'initialize', perTaskStopAffordance: true, promptSuggestions: true } }))

    await service.send(created.id, 'Fix the parser')
    await settle()
    expect(service.get(created.id).chat).toEqual({ turn: 'idle', suggestion: 'run the tests' })

    service.setPromptSuggestions(false)
    expect(service.get(created.id).chat).toEqual({ turn: 'idle' })
    expect(daemon.writes.map((write) => write.frame)).toContainEqual(expect.objectContaining({ request: { subtype: 'set_prompt_suggestions_paused', paused: true } }))
  })

  it('stops a chat agent only once it has exited, forcing it when it will not go', async () => {
    const created = await service.create('claude', [])
    const sessionId = created.sessionId!
    await service.stop(created.id)
    expect(daemon.killed).toEqual([{ sessionId, force: false }])
    expect(daemon.released).toContain(sessionId)
    expect(service.get(created.id).sessionId).toBeNull()
  })

  it('hands off with the handoff prompt and the user\'s note as the first message, keeping only the note as said', async () => {
    const created = await codexOpens(service.create('codex', []))
    await service.stop(created.id)
    const handed = await service.handoff(created.id, 'claude', 'watch the tests', false)
    const [first] = daemon.written(handed.sessionId!).filter((frame) => JSON.stringify(frame).includes('"type":"user"'))
    expect(JSON.stringify(first)).toContain('请先阅读 Conclave 移交文件')
    expect(JSON.stringify(first)).toContain('watch the tests')
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['watch the tests'])
    expect(service.get(created.id).title).not.toContain('Conclave')
  })

  it('retains space attribution while a conversation is renamed and archived', async () => {
    const catalog = new SpaceStore(tasks.database(), new NodeRegistry(tasks.database()))
    catalog.save(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio' }))
    service.setWorkbenches(catalog)
    const draft = await service.create('claude', [], false, { spaceId: 'studio', deferStart: true })
    expect(draft.spaceId).toBe('studio')
    expect(service.rename(draft.id, 'Draft').spaceId).toBe('studio')
    expect((await service.setArchived(draft.id, true)).spaceId).toBe('studio')
    expect(store.get(draft.id)?.archivedAt).toEqual(expect.any(Number))
    expect(serve().get(draft.id)).toMatchObject({ title: 'Draft', spaceId: 'studio' })
  })

  it('keeps nothing as said for a handoff without a note', async () => {
    const created = await codexOpens(service.create('codex', []))
    await service.stop(created.id)
    await service.handoff(created.id, 'claude', '', false)
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user')).toEqual([])
    expect(service.get(created.id).title).toBe('新会话')
  })

  it('runs Codex through app-server and binds the thread it opens', async () => {
    const created = await codexOpens(service.create('codex', []))
    expect(daemon.spawns[0]).toMatchObject({ command: 'codex' })
    expect(daemon.spawns[0]?.args.slice(0, 1)).toEqual(['app-server'])
    // The peer CLI note is a codex config override, not a user message.
    expect(daemon.spawns[0]?.args.join('\n')).toContain('developer_instructions="You can delegate work to other agents or nodes using the conclave CLI')
    expect(daemon.written('pipe-1').find((frame) => JSON.stringify(frame).includes('thread/start')))
      .toMatchObject({ params: { approvalPolicy: 'on-request', sandbox: 'workspace-write' } })
    expect(service.stages(created.id)[0]?.providerSessionId).toBe('thread-1')
  })

  it('answers a question Codex asks in passing with a message, into the turn while it runs and after it otherwise', async () => {
    const created = await codexOpens(service.create('codex', []))
    const sessionId = created.sessionId!
    daemon.reply = () => {}
    await service.send(created.id, 'release it')
    await settle()
    daemon.emit(sessionId, { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    const asked = (id: string) => ({
      method: 'item/completed',
      params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', id, text: '可以提交吗？\n- 可以\n- 先不要', delivery: 'async', questions: [{ title: '可以提交吗？', options: ['可以', '先不要'] }] } }
    })
    daemon.emit(sessionId, asked('call_1'))
    expect(service.get(created.id).chat).toMatchObject({ turn: 'running', request: { requestId: 'async:call_1', kind: 'question', title: '可以提交吗？', open: 1, async: true } })

    await service.respond(created.id, 'async:call_1', { decision: 'allow', answers: { q1: ['可以'] } })
    expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/steer', params: { input: [{ type: 'text', text: '可以' }], expectedTurnId: 'turn-1' } })
    expect(service.get(created.id).chat?.request).toBeUndefined()

    daemon.emit(sessionId, asked('call_2'))
    daemon.emit(sessionId, { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } })
    expect(service.get(created.id).chat).toMatchObject({ turn: 'idle', request: { requestId: 'async:call_2', async: true } })
    await service.respond(created.id, 'async:call_2', { decision: 'allow', answers: { q1: ['先不要'] } })
    expect(daemon.written(sessionId).at(-1)).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text', text: '先不要' }] } })
  })

  it('preserves a failed handshake native identity and protocol log until deletion', async () => {
    const removed: string[] = []
    service.setNativeDeletion({
      adapter: () => ({ resolve: async (target) => ({ id: target.providerSessionId, root: '/test-history', locator: target.providerSessionId, cwd: target.cwd }),
        children: async () => [], remove: async (session) => { removed.push(session.id) } }),
      executor: { command: async () => '', acp: async () => ({}) }, home: () => undefined
    }, async () => {})
    daemon.answerInit = false
    const created = await service.create('claude', [], false, { deferStart: true })
    const starting = service.continue(created.id)
    const rejection = expect(starting).rejects.toMatchObject({ reason: 'chat-start-failed' })
    while (!daemon.sessions.get('pipe-1')) await settle()
    daemon.exit('pipe-1', 1)
    await rejection
    const [failed] = service.stages(created.id)
    expect(failed?.providerSessionId).toBeTruthy()
    expect(store.nativeTargets([created.id]).length + store.nativeSessions([created.id]).length).toBeGreaterThan(0)
    expect(existsSync(path.join(root, 'sessions', created.id, 'stages', `${failed!.id}.jsonl`))).toBe(true)
    await service.delete(created.id)
    expect(removed).toEqual([failed!.providerSessionId])
  })

  it('captures new artifact homes when a session resumes on another account and passes only that session’s newest scopes', async () => {
    let active = 'a'
    const scope = (account: string, id: string) => ({ root: path.join(root, account, 'brain'), locator: path.join(root, account, 'brain', id) })
    service.setAccounts({ activeOf: () => active, launch: async () => ({ id: active, env: { CLAUDE_CONFIG_DIR: path.join(root, active) } }) })
    service.setNativeDeletion({
      adapter: () => ({ capture: (target) => ({ ...target, artifacts: [scope(active, target.providerSessionId)] }),
        resolve: async (target) => ({ id: target.providerSessionId, root: '/shared-history', locator: `/shared-history/${target.providerSessionId}.db`, cwd: target.cwd, artifacts: target.artifacts }),
        children: async () => [], remove: async () => {} }),
      executor: { command: async () => '', acp: async () => ({}) }, home: () => undefined
    }, async () => {})
    const command = vi.spyOn(adapterOf('claude'), 'command')
    try {
      const created = await service.create('claude', [])
      await service.send(created.id, 'save this session')
      await settle()
      await service.stop(created.id)
      const provider = service.stages(created.id)[0]!.providerSessionId!
      store.rememberNativeSession(created.id, 'claude', 'unrelated', '/project', null,
        { id: 'unrelated', root: '/other', locator: '/other/unrelated.db', cwd: '/project', artifacts: [scope('unrelated', 'unrelated')] })
      active = 'b'
      await service.continue(created.id)
      await settle()
      expect(command.mock.calls.at(-1)?.[0].sessionArtifacts).toEqual([scope('a', provider)])
      expect(store.nativeSessions([created.id]).find((entry) => entry.providerSessionId === provider)?.session.artifacts).toEqual([scope('b', provider), scope('a', provider)])
      await service.stop(created.id)
      active = 'c'
      await service.continue(created.id)
      expect(command.mock.calls.at(-1)?.[0].sessionArtifacts).toEqual([scope('b', provider), scope('a', provider)])
    } finally { command.mockRestore() }
  })

  it('resumes a legacy native artifact locator after its original home is no longer the default', async () => {
    const created = await service.create('claude', [])
    await service.send(created.id, 'old session')
    await settle()
    await service.stop(created.id)
    const provider = service.stages(created.id)[0]!.providerSessionId!
    const old = { root: path.join(root, 'old', 'brain'), locator: path.join(root, 'old', 'brain', provider) }
    const current = { root: path.join(root, 'new', 'brain'), locator: path.join(root, 'new', 'brain', provider) }
    store.rememberNativeSession(created.id, 'claude', provider, created.workspacePath, null,
      { id: provider, root: '/shared-history', locator: old.locator, cwd: created.workspacePath })
    service.setNativeDeletion({
      adapter: () => ({ capture: (target) => ({ ...target, artifacts: [current] }),
        resolve: async (target) => ({ id: target.providerSessionId, root: '/shared-history', locator: `/shared-history/${provider}.db`, cwd: target.cwd, artifacts: target.artifacts }),
        children: async () => [], remove: async () => {} }),
      executor: { command: async () => '', acp: async () => ({}) }, home: () => path.join(root, 'new')
    }, async () => {})
    const command = vi.spyOn(adapterOf('claude'), 'command')
    try {
      await service.continue(created.id)
      await settle()
      expect(command.mock.calls.at(-1)?.[0].sessionArtifacts).toEqual([old])
      expect(store.nativeSessions([created.id])[0]?.session.artifacts).toEqual([current, old])
    } finally { command.mockRestore() }
  })

  it('keeps archived helper native ownership on the parent for later deletion', async () => {
    const removed: string[] = []
    service.setNativeDeletion({
      adapter: () => ({ resolve: async (target) => ({ id: target.providerSessionId, root: '/test-history', locator: target.providerSessionId, cwd: target.cwd }),
        children: async () => [], remove: async (session) => { removed.push(session.id) } }),
      executor: { command: async () => '', acp: async () => ({}) }, home: () => undefined
    }, async () => {})
    const parent = await service.create('claude', [], false, { deferStart: true })
    const helper = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    store.startStage(helper.id, 'claude', 'archived-helper-native', 0)
    await service.setArchived(parent.id, true)
    expect(store.helper(parent.id)).toBeNull()
    expect(removed).toEqual([])
    await service.setArchived(parent.id, false)
    await service.delete(parent.id)
    expect(removed).toEqual(['archived-helper-native'])
  })

  it('drops a chat stage that fails to start, leaving nothing to resume', async () => {
    daemon.answerInit = false
    daemon.reply = () => {}
    const creating = service.create('claude', [])
    while (!daemon.sessions.get('pipe-1')) await settle()
    daemon.sessions.get('pipe-1')!.stderr = 'Not logged in'
    daemon.exit('pipe-1', 1)
    await expect(creating).rejects.toMatchObject({ reason: 'chat-start-failed' })
    const [conversation] = service.list()
    expect(service.stages(conversation!.id)).toEqual([])
    expect(conversation?.sessionId).toBeNull()
  })

  it('remembers a switched option for the next start, and bypass only when allowed', async () => {
    const created = await service.create('claude', [])
    await service.setOption(created.id, 'permissionMode', 'plan')
    expect(daemon.written(created.sessionId!).at(-1)).toMatchObject({ request: { subtype: 'set_permission_mode', mode: 'plan' } })
    await expect(service.setOption(created.id, 'permissionMode', 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await service.stop(created.id)
    await service.continue(created.id, true)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--allow-dangerously-skip-permissions']))
  })

  it('remembers a Codex model switch with the effort supported by the destination model', async () => {
    const line = await codexOpens(service.create('codex', []))
    const session = line.sessionId!
    daemon.emit(session, { id: 'conclave-models', result: { data: [
      { id: 'gpt-6.3-astra', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'persistent' }], defaultReasoningEffort: 'medium' },
      { id: 'gpt-6.2-astra', supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }
    ] } })
    await service.setOption(line.id, 'model', 'gpt-6.3-astra')
    await service.setOption(line.id, 'effort', 'persistent')
    expect(store.chatOptions(line.id).codex).toEqual({ model: 'gpt-6.3-astra', effort: 'persistent' })
    await service.setOption(line.id, 'model', 'gpt-6.2-astra')
    await service.stop(line.id)
    expect(store.chatOptions(line.id).codex).toEqual({ model: 'gpt-6.2-astra', effort: 'low' })
  })

  it('remembers the mode the stage was left in, as approving a plan leaves it', async () => {
    const created = await service.create('claude', [])
    await service.setOption(created.id, 'permissionMode', 'plan')
    await settle()
    // Carrying out the plan with edits accepted: Claude reports the switch itself.
    daemon.emit(created.sessionId!, { type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' })
    await settle()
    await service.stop(created.id)
    await service.continue(created.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
  })

  it('starts a new chat in the permission mode picked for it, one the agent has', async () => {
    const created = await service.create('claude', [], false, { permissionMode: 'plan' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']))
    expect(service.get(created.id).chatOptions?.permissionMode).toBe('plan')
    await expect(service.create('claude', [], false, { permissionMode: 'readOnly' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.list()).toHaveLength(1)
  })

  it('switches a project\'s branch while the agent is idle, counting changes from there and telling the agent next', async () => {
    const repo = path.join(root, 'app')
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('branch', 'feature')
    git('checkout', '-q', 'feature')
    git('commit', '-q', '--allow-empty', '-m', 'feature work')
    git('checkout', '-q', 'main')
    const created = await service.create('claude', [repo])
    const [project] = created.projectPaths
    await settle()

    const options = await service.branchOptions(created.id)
    expect(options).toMatchObject([{ path: project, git: true, branch: 'main', sharedWith: [] }])
    expect(options[0]?.refs.sort()).toEqual(['refs/heads/feature', 'refs/heads/main'])
    await service.switchBranch(created.id, project!, 'refs/heads/feature')
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('feature')
    // The feature branch's own commit is not the conversation's doing.
    expect((await service.changes(created.id))[0]?.commits).toEqual([])
    await service.createBranch(created.id, project!, 'fix/login')

    await service.send(created.id, 'Carry on')
    await settle()
    expect(service.messages(created.id).map((message) => message.text)[0])
      .toBe('（我切换了分支：app 现在在分支 fix/login。文件已经变了，需要时请重新读。）\n\nCarry on')
    // The title is the user's own words.
    expect(service.get(created.id).title).toBe('Carry on')
    await service.send(created.id, 'And then')
    await settle()
    expect(service.messages(created.id).filter((message) => message.role === 'user').map((message) => message.text)[1]).toBe('And then')
    await expect(service.switchBranch(created.id, root, 'refs/heads/main')).rejects.toMatchObject({ reason: 'repo-not-found' })
  })

  it('marks what its agent starts as the conversation\'s, to find a server the agent outlives', async () => {
    const created = await service.create('claude', [])
    expect(daemon.spawns.at(-1)?.env).toMatchObject({ CONCLAVE_OWNER: `conversation:${created.id}`, CONCLAVE_NATIVE_SESSION_LOG: path.join(root, 'sessions', created.id, 'owned-sessions.jsonl') })
  })

  it('offers a new chat the models the agent listed last, after a restart too, and starts with one picked', async () => {
    const created = await service.create('claude', [])
    const ids = async () => (await service.chatCatalog('claude'))?.models.map((model) => model.id)
    expect(await ids()).toEqual(['sonnet', 'haiku'])
    await service.stop(created.id)
    service = serve()
    const probe = vi.fn(async (_agent: AgentKind, account?: string) => {
      if (account) throw new Error('test CLI offline')
      return null
    })
    service.setAccounts({ activeOf: () => 'default', launch: probe })
    expect(await ids()).toEqual(['sonnet', 'haiku'])
    expect(probe).toHaveBeenCalledWith('claude', 'default')
    expect(store.savedChatCatalog('claude', 'default')?.catalog.models.map(model => model.id)).toEqual(['sonnet', 'haiku'])
    await service.create('claude', [], false, { model: 'haiku' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    // An effort alone goes with the default model, Sonnet here.
    await service.create('claude', [], false, { effort: 'high' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--effort', 'high']))
    await expect(service.create('claude', [], false, { model: 'opus' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.create('claude', [], false, { model: 'haiku', effort: 'low' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
  })

  it('recovers a pre-cache catalog from an older stage when the newest stage has no models', async () => {
    const conversation = await service.create('claude', [])
    await service.stop(conversation.id)
    tasks.database().exec('DELETE FROM agent_catalogs')
    const empty = store.startStage(conversation.id, 'claude', null, 0)
    store.endStage(empty.id, 0)
    expect(store.latestChatStage('claude', 'default')?.id).toBe(empty.id)
    service = serve()
    const probe = vi.fn().mockRejectedValue(new Error('test CLI offline'))
    service.setAccounts({ activeOf: () => 'default', launch: probe })
    const history = service.chatCatalog('claude')
    await expect(service.chatCatalog('claude', { refresh: true })).resolves.toBeNull()
    expect((await history)?.models.map(model => model.id)).toEqual(['sonnet', 'haiku'])
    expect(store.savedChatCatalog('claude', 'default')?.catalog.models.map(model => model.id)).toEqual(['sonnet', 'haiku'])
    expect(probe).toHaveBeenCalledOnce()
  })

  it('persists a preferred-account stage without publishing it as the selected account', async () => {
    const emit = vi.fn<(event: ConversationEvent) => void>()
    service = serve(emit)
    service.setAccounts({ activeOf: () => 'default', launch: async (_agent, id = 'default') => ({ id, env: null }) })
    const draft = await service.create('claude', [], false, { deferStart: true })
    store.setSpace(draft.id, 'default', 'work')
    await service.continue(draft.id)
    expect(store.savedChatCatalog('claude', 'work')?.catalog.models.map(model => model.id)).toEqual(['sonnet', 'haiku'])
    expect(store.savedChatCatalog('claude', 'default')).toBeNull()
    expect(emit.mock.calls.flat().filter(event => event.type === 'catalogChanged')).toEqual([])
  })

  it.each([true, false])('confirms the catalog probe has stopped before durable cleanup (released during kill: %s)', async (released) => {
    const remove = vi.fn().mockResolvedValue(undefined)
    service.setNativeDeletion({
      adapter: () => ({ resolve: async () => null, children: async () => [], remove }),
      executor: { command: async () => '', acp: async () => null },
      home: () => undefined
    }, async () => {})
    const session = { id: 'catalog-session', root, locator: path.join(root, 'catalog-session'), cwd: root }
    const processId = 'catalog-process'
    daemon.sessions.set(processId, { io: 'pipe', output: '', stderr: '', exitCode: null })
    await service.registerNative('antigravity', session, processId)
    const request = daemon.request
    const kill = vi.fn(() => {
      if (released) daemon.sessions.delete(processId)
      throw new Error(released ? 'session-not-found' : 'kill-refused')
    })
    daemon.request = async (method, params) => method === 'kill' ? kill() : request(method, params)
    const cleanup = service.cleanupNative('antigravity', session)
    if (released) {
      await cleanup
    } else {
      await expect(cleanup).rejects.toMatchObject({ reason: 'conversation-cleanup-failed' })
      expect(remove).not.toHaveBeenCalled()
      expect(store.deletions()).toMatchObject([{ processSessionId: processId, state: 'failed', error: 'kill-refused' }])
      daemon.sessions.delete(processId)
      await service.cleanupNative('antigravity', session)
    }
    expect(kill).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledOnce()
    expect(store.deletions()).toEqual([])
  })

  it('preserves a rejected conversation stop and records a subsequent unexpected process exit', async () => {
    const running = await service.create('claude', [])
    const request = daemon.request
    daemon.request = async (method, params) => {
      if (method === 'kill') throw new Error('kill-refused')
      return request(method, params)
    }
    await expect(service.stop(running.id)).rejects.toThrow('kill-refused')
    expect(service.get(running.id).sessionId).toBe(running.sessionId)
    daemon.exit(running.sessionId!, 7)
    expect(store.latestStage(running.id, 'claude')?.exitCode).toBe(7)
  })

  it('hands off to the model and effort picked, refusing one the agent does not list before stopping anything', async () => {
    const created = await service.create('claude', [])
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', false))
    await expect(service.handoff(created.id, 'claude', '', true, undefined, { model: 'opus' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.get(created.id)).toMatchObject({ agent: 'codex', sessionId: codex.sessionId })
    await service.handoff(created.id, 'claude', '', true, undefined, { model: 'haiku' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--model', 'haiku']))
    expect(service.get(created.id).chatOptions).toMatchObject({ model: 'haiku' })
  })

  it('hands off in the permission mode picked, refusing one the agent lacks before stopping anything', async () => {
    const created = await service.create('claude', [])
    await expect(service.handoff(created.id, 'codex', '', true, undefined, { permissionMode: 'auto' })).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    expect(service.get(created.id)).toMatchObject({ agent: 'claude', sessionId: created.sessionId })
    const codex = await codexOpens(service.handoff(created.id, 'codex', '', true, undefined, { permissionMode: 'readOnly' }))
    expect(service.get(created.id).chatOptions).toMatchObject({ permissionMode: 'readOnly' })
    expect(daemon.written(codex.sessionId!).find((frame) => JSON.stringify(frame).includes('thread/start')))
      .toMatchObject({ params: { sandbox: 'read-only' } })
    await service.handoff(created.id, 'claude', '', true, undefined, { permissionMode: 'plan' })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']))
  })

  it('takes options for the next start while no agent runs, from what the last stage offered', async () => {
    const created = await service.create('claude', [])
    await service.stop(created.id)
    await service.setOption(created.id, 'model', 'sonnet')
    await service.setOption(created.id, 'effort', 'high')
    await service.setOption(created.id, 'permissionMode', 'plan')
    expect(service.get(created.id).chatOptions).toEqual({ permissionMode: 'plan', model: 'sonnet', effort: 'high' })
    await expect(service.setOption(created.id, 'model', 'opus')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(created.id, 'effort', 'max')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    await expect(service.setOption(created.id, 'permissionMode', 'readOnly')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    // Haiku takes no effort, so the one chosen for Sonnet goes with it.
    await service.setOption(created.id, 'model', 'haiku')
    expect(service.get(created.id).chatOptions).toMatchObject({ model: 'haiku', effort: null })
    await service.setOption(created.id, 'model', 'sonnet')
    await service.setOption(created.id, 'effort', 'low')
    await service.continue(created.id)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan', '--model', 'sonnet', '--effort', 'low']))
  })

  it('takes options for next start on imported or deferred conversations without stage state, using catalog', async () => {
    // The models a CLI lists are the agent's own and change with it, so they stand in for the
    // catalog here: with no stage to read them from, core would otherwise ask the installed Codex.
    vi.spyOn(service, 'chatCatalog').mockResolvedValue({
      models: [{ id: 'gpt-6-sol', label: 'GPT-6-Sol', description: null, efforts: ['low', 'high'], isDefault: true }]
    })
    const imported = await service.create('codex', [], undefined, { deferStart: true })
    service.importStage(imported.id, 'codex', 'ext-session-1', { entries: [], messages: [] })
    await service.setOption(imported.id, 'model', 'gpt-6-sol')
    await service.setOption(imported.id, 'effort', 'low')
    await service.setOption(imported.id, 'permissionMode', 'ask')
    expect(service.get(imported.id).chatOptions).toMatchObject({ model: 'gpt-6-sol', effort: 'low', permissionMode: 'ask' })
  })

  it('lets an idle chat agent go after 30 minutes, and never one with work in hand', async () => {
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    daemon.reply = () => {}
    const busy = await service.create('claude', [])
    await service.send(busy.id, 'still going')
    await settle()
    await service.releaseIdle(Date.now() + 29 * 60_000)
    expect(service.get(idle.id).sessionId).not.toBeNull()
    await service.releaseIdle(Date.now() + 31 * 60_000)
    expect(service.get(idle.id)).toMatchObject({ sessionId: null, lastExit: { code: null } })
    expect(service.get(busy.id).sessionId).not.toBeNull()
  })

  it('lets every idle chat agent go at once when asked, as before an update, still not one at work', async () => {
    const idle = await service.create('claude', [])
    await service.send(idle.id, 'first')
    await settle()
    daemon.reply = () => {}
    const busy = await service.create('claude', [])
    await service.send(busy.id, 'still going')
    await settle()
    expect(await service.releaseIdle(Infinity)).toBe(1)
    expect(service.get(idle.id).sessionId).toBeNull()
    expect(service.get(busy.id).sessionId).not.toBeNull()
  })

  it('makes way for a handoff from an idle agent but not a working one, which a continue leaves as it is', async () => {
    const idle = await service.create('claude', [])
    expect((await codexOpens(service.handoff(idle.id, 'codex', '', false))).agent).toBe('codex')
    expect(daemon.killed).toEqual([{ sessionId: idle.sessionId, force: false }])

    daemon.reply = () => {}
    const working = await service.create('claude', [])
    await service.send(working.id, 'still going')
    await settle()
    await expect(service.handoff(working.id, 'codex', '', false)).rejects.toMatchObject({ reason: 'conversation-running' })
    const spawned = daemon.spawns.length
    expect((await service.continue(working.id)).sessionId).toBe(working.sessionId)
    expect(daemon.spawns).toHaveLength(spawned)
  })

  function workspace(extra: object = {}) {
    const catalog = new SpaceStore(tasks.database(), new NodeRegistry(tasks.database()))
    const space = catalog.save(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', ...extra }))
    service.setWorkbenches(catalog)
    return { catalog, space }
  }

  it('resumes a historical task chat for a scheduled quota continuation', async () => {
    const chat = store.create('claude', root, [root], undefined, {}, { id: 'old', title: 'History' })
    expect(service.list()).toEqual([])
    const ready = await service.continue(chat.id)
    expect(ready.sessionId).toBeTruthy()
    await service.send(chat.id, 'continue', [], false, false, 'schedule:old')
    await settle()
    expect(service.sentRef(chat.id, 'schedule:old', 0)).toBe(true)
    expect(service.list(true)[0]?.taskId).toBe('old')
    expect(service.messages(chat.id)[0]?.text).toBe('continue')
  })

  it('opens an independent chat for each space even when they share the project', async () => {
    workspace()
    const first = await service.create('claude', [root], false, { spaceId: 'default', deferStart: true })
    const second = await service.create('claude', [root], false, { spaceId: 'studio', deferStart: true })
    expect(first.id).not.toBe(second.id)
    expect(first.spaceId).toBe('default')
    expect(second.spaceId).toBe('studio')
    expect(first.projectPaths).toEqual(second.projectPaths)
    expect(service.list()).toHaveLength(2)
    expect(serve().get(first.id).spaceId).toBe('default')
    expect(serve().get(second.id).spaceId).toBe('studio')
    expect(daemon.spawns).toHaveLength(0)
  })

  it('applies an explicit empty space MCP selection on a free chat', async () => {
    workspace({ mcpServers: [] })
    const chat = await service.create('claude', [], false, { spaceId: 'studio', deferStart: true })
    expect(chat.mcpServers).toEqual([])
    expect(serve().get(chat.id).mcpServers).toEqual([])
    expect(daemon.spawns).toEqual([])
  })

  it('allows a chat to override the space MCP selection', async () => {
    workspace({ mcpServers: ['stage'] })
    const chat = await service.create('claude', [], false, { spaceId: 'studio', mcpServers: ['reports'], deferStart: true })
    expect(chat.mcpServers).toEqual(['reports'])
    expect(store.get(chat.id)?.mcpServers).toEqual(['reports'])
    expect(chat.spaceId).toBe('studio')
  })

  it('keeps a custom workspace through restart and message dispatch', async () => {
    workspace()
    const chat = await service.create('claude', [root], false, { spaceId: 'studio', deferStart: true })
    service = serve()
    await service.continue(chat.id)
    await service.send(chat.id, 'proofread')
    await settle()
    expect(service.get(chat.id).spaceId).toBe('studio')
    expect(store.get(chat.id)?.spaceId).toBe('studio')
    expect(service.messages(chat.id)[0]?.text).toBe('proofread')
    expect(service.stages(chat.id)).toHaveLength(1)
    expect(service.list().map(item => item.id)).toEqual([chat.id])
  })

  it('rejects a missing space without opening a chat or process', async () => {
    workspace()
    await expect(service.create('claude', [root], false, { spaceId: 'missing', deferStart: true }))
      .rejects.toMatchObject({ reason: 'space-not-found' })
    expect(store.list()).toEqual([])
    expect(service.list()).toEqual([])
    expect(daemon.spawns).toEqual([])
    expect(projects.recent()).toEqual([])
  })

  it('inherits a parent space for a helper', async () => {
    workspace()
    const parent = await service.create('claude', [root], false, { spaceId: 'studio', deferStart: true })
    const child = await service.create('claude', [], false, { helperOf: parent.id, deferStart: true })
    expect(child.spaceId).toBe(parent.spaceId)
    expect(service.helper(parent.id)?.id).toBe(child.id)
    expect(child.projectPaths).toEqual(parent.projectPaths)
    expect(store.get(child.id)?.spaceId).toBe('studio')
  })

  it('keeps a space until its conversation has been removed', async () => {
    const { catalog, space } = workspace()
    const chat = await service.create('claude', [root], false, { spaceId: space.id, deferStart: true })
    expect(() => catalog.delete(space.id)).toThrow('space-in-use')
    expect(catalog.spaces().map(s => s.id)).toContain(space.id)
    await service.delete(chat.id)
    catalog.delete(space.id)
    expect(catalog.spaces().map(s => s.id)).toEqual(['default'])
    expect(store.get(chat.id)).toBeNull()
  })

  it('restarts an idle chat agent on its session to give it the additional projects, the primary kept', async () => {
    const app = mkdtempSync(path.join(root, 'app-'))
    const web = mkdtempSync(path.join(root, 'web-'))
    const created = await service.create('claude', [app])
    const first = daemon.spawns.at(-1)!.args
    await service.send(created.id, 'hello')
    await settle()
    const added = await service.setAdditionalProjects(created.id, [web])
    expect(added.projectPaths).toEqual([realpathSync(app), realpathSync(web)])
    expect(daemon.spawns).toHaveLength(2)
    expect(daemon.spawns.at(-1)).toMatchObject({ cwd: realpathSync(app) })
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', sessionArg(first), '--add-dir', realpathSync(web)]))
    expect(projects.recent()).toContain(web)
    // The same list again changes nothing; the primary cannot come in as one of them.
    await service.setAdditionalProjects(created.id, [web])
    expect(daemon.spawns).toHaveLength(2)
    await expect(service.setAdditionalProjects(created.id, [app])).rejects.toMatchObject({ reason: 'duplicate-project' })
    await service.stop(created.id)
    const removed = await service.setAdditionalProjects(created.id, [])
    expect(removed.projectPaths).toEqual([realpathSync(app)])
    expect(removed.sessionId).toBeNull()
    expect(daemon.spawns).toHaveLength(2)
  })

  it('keeps the additional projects of a working agent, a task\'s chat and a projectless conversation', async () => {
    const web = mkdtempSync(path.join(root, 'web-'))
    daemon.reply = () => {}
    const working = await service.create('claude', [root])
    await service.send(working.id, 'still going')
    await settle()
    await expect(service.setAdditionalProjects(working.id, [web])).rejects.toMatchObject({ reason: 'chat-busy' })
    const scratch = await service.create('claude', [])
    await expect(service.setAdditionalProjects(scratch.id, [web])).rejects.toMatchObject({ reason: 'managed-workspace' })
    const started = store.create('claude', web, [web], undefined, {}, { id: 'old', title: 'History' })
    await expect(service.setAdditionalProjects(started.id, [root])).rejects.toMatchObject({ reason: 'task-conversation' })
  })

  it('deletes an empty space chat without touching its project', async () => {
    workspace()
    const draft = await service.create('claude', [root], false, { spaceId: 'studio', deferStart: true })
    await service.delete(draft.id)
    expect(store.get(draft.id)).toBeNull()
    expect(existsSync(root)).toBe(true)
    expect(service.list()).toEqual([])
  })

  it('takes a running chat stage back after core restarts', async () => {
    const created = await service.create('claude', [])
    await service.send(created.id, 'first')
    await settle()
    const written = daemon.written(created.sessionId!).length

    service = serve()
    await service.reconcile((await daemon.request('list', {})).sessions)
    expect(daemon.written(created.sessionId!)).toHaveLength(written)
    await service.send(created.id, 'second')
    await settle()
    expect(service.messages(created.id).map((message) => message.text))
      .toEqual(['first', 'echo: first', 'second', 'echo: second'])
  })
  it('sends only images the store holds, each once, and notes them in the message it keeps', async () => {
    const created = await service.create('claude', [])
    await expect(service.send(created.id, 'see', [`${'b'.repeat(64)}.png`])).rejects.toMatchObject({ reason: 'attachment-not-found' })
    const stored = await attachmentsAt(root).put(pngBytes(4, 3))
    await service.send(created.id, 'see', [stored.id, stored.id])
    await settle()
    expect(daemon.written(created.sessionId!).at(-1)).toMatchObject({ message: { content: [{ type: 'image' }, { type: 'text', text: 'see' }] } })
    expect(service.chatPage(created.id).items.find((item) => item.kind === 'user')).toMatchObject({ images: [{ id: stored.id, width: 4, height: 3 }] })
    expect(service.messages(created.id)[0]?.text).toBe('see\n\n（附了 1 张图片）')
  })

  describe('retired model routes', () => {
    async function historical(running = false) {
      const line = await service.create('claude', [], false, { deferStart: !running })
      markHistoricallyRouted(tasks.database(), line.id)
      return line
    }

    it('refuses explicit provider selection before opening a process', async () => {
      await expect(service.create('claude', [], false, { modelProvider: retiredProviderId })).rejects.toMatchObject({ reason: retiredProviderReason })
      expect(store.list()).toEqual([])
      expect(daemon.spawns).toEqual([])
    })

    it('does not inherit the old provider default from persisted spaces', async () => {
      workspace()
      tasks.database().prepare(`UPDATE workbench_spaces_v2 SET data_json = json_set(data_json, '$.modelProvider', ?) WHERE id = 'studio'`).run(retiredProviderId)
      const line = await service.create('claude', [], false, { spaceId: 'studio' })
      expect(line).toMatchObject({ modelProvider: null, spaceId: 'studio' })
      expect(service.stages(line.id)).toMatchObject([{ route: null }])
    })

    it('rejects the first message before durably accepting it', async () => {
      const line = await historical()
      await expect(service.submit(line.id, { ref: 'first', text: 'hello' })).rejects.toMatchObject({ reason: retiredProviderReason })
      expect(store.get(line.id)?.initialMessage).toBeUndefined()
    })

    it('does not forward a message to a daemon session already running', async () => {
      const line = await historical(true)
      const before = daemon.written(line.sessionId!)
      await expect(service.send(line.id, 'continue')).rejects.toMatchObject({ reason: retiredProviderReason })
      expect(daemon.written(line.sessionId!)).toEqual(before)
    })

    it('stops a surviving routed process during reconciliation without clearing historical ids', async () => {
      const line = await historical(true)
      service = serve()
      await service.reconcile((await daemon.request('list', {})).sessions)
      expect(store.get(line.id)).toMatchObject({ sessionId: null, modelProvider: retiredProviderId })
      expect(daemon.killed).toEqual([{ sessionId: line.sessionId, force: false }])
    })

    it('will not fork from an old routed Line', async () => {
      const line = await historical()
      await expect(service.fork(line.id, 'old-stage', 'old-turn')).rejects.toMatchObject({ reason: retiredProviderReason })
      expect(store.list()).toHaveLength(1)
      expect(daemon.spawns).toEqual([])
    })

    it('never resumes a historical route even when only the stage holds the route', async () => {
      const line = await service.create('claude', [])
      await service.send(line.id, 'record')
      await settle()
      const first = service.stages(line.id)[0]!
      await service.stop(line.id)
      tasks.database().prepare('UPDATE conversation_stages SET provider_route = ? WHERE id = ?').run(JSON.stringify(historicalStageRoute), first.id)
      await service.continue(line.id)
      expect(daemon.spawns.at(-1)?.args).not.toContain('--resume')
      expect(service.stages(line.id)).toMatchObject([{ id: first.id, route: historicalStageRoute }, { route: null }])
    })
  })

  describe('forking at a message', () => {
    const userTexts = (id: string) => service.chatPage(id).items.flatMap((item) => (item.kind === 'user' ? [item.text] : []))
    const stageOf = (id: string) => service.stages(id).at(-1)!

    async function twoTurns() {
      const source = await service.create('claude', [])
      await service.send(source.id, 'first')
      await settle()
      await service.send(source.id, 'second')
      await settle()
      return source
    }

    it("forks through an agent's reply: the chat to there, the session from there, the same folder", async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      const fork = await service.fork(source.id, stage.id, reply.id)
      expect(fork).toMatchObject({ agent: 'claude', forkedFromId: source.id, title: `${service.get(source.id).title} · 分支`, titleLocked: true, workspacePath: source.workspacePath })
      expect(fork.projectPaths).toEqual(source.projectPaths)
      const spawn = daemon.spawns.at(-1)!
      expect(spawn.cwd).toBe(source.workspacePath)
      expect(spawn.args).toEqual(expect.arrayContaining(['--resume', stage.providerSessionId, '--resume-session-at', 'uuid-first', '--fork-session']))
      expect(spawn.args).not.toContain('--session-id')
      // The copied chat ends with the first turn; the second never happened here.
      expect(userTexts(fork.id)).toEqual(['first'])
      expect(service.chatPage(fork.id).items.filter((item) => item.kind === 'turn')).toHaveLength(1)
      expect(store.messages(fork.id).map((message) => message.text)).toEqual(['first', 'echo: first'])
      expect(service.stages(fork.id)).toHaveLength(2)
      expect(service.stages(fork.id)[0]?.endedAt).not.toBeNull()
      // The source goes on untouched.
      expect(userTexts(source.id)).toEqual(['first', 'second'])
      expect(service.get(source.id).sessionId).not.toBeNull()
    })

    it('forks before a user message, leaving that message for the user to send', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const second = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'second')!
      const fork = await service.fork(source.id, stage.id, second.id)
      await settle()
      expect(daemon.spawns.at(-1)!.args).toEqual(expect.arrayContaining(['--resume-session-at', 'uuid-first', '--fork-session']))
      expect(userTexts(fork.id)).toEqual(['first'])
      expect(service.chatPage(fork.id).items.filter((item) => item.kind === 'assistant').map((item) => item.text)).toEqual(['echo: first'])
      expect(store.messages(fork.id).map((message) => message.text)).toEqual(['first', 'echo: first'])
      expect(service.get(fork.id).chat?.turn).toBe('idle')
    })

    it('branches from the visible chat instead of the session when a record is asked for', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      const fork = await service.fork(source.id, stage.id, reply.id, { context: 'record' })
      const args = daemon.spawns.at(-1)!.args
      expect(args).toContain('--session-id')
      expect(args).not.toContain('--resume')
      expect(JSON.stringify(daemon.written(service.get(fork.id).sessionId ?? ''))).toContain('请先阅读 Conclave 分叉记录')
      // The record is Conclave's, so it is shown as a line but never kept as something said.
      expect(store.messages(fork.id).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['first'])
    })

    it('forks onto another agent, which starts from the record and never the session', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const reply = service.chatPage(source.id).items.find((item) => item.kind === 'assistant' && item.text === 'echo: first')!
      const fork = await codexOpens(service.fork(source.id, stage.id, reply.id, { agent: 'codex' }))
      expect(fork).toMatchObject({ agent: 'codex', forkedFromId: source.id })
      const frames = daemon.written(fork.sessionId ?? '')
      expect(frames).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'thread/start' })]))
      expect(frames.some((frame) => JSON.stringify(frame).includes('thread/fork'))).toBe(false)
      const written = JSON.stringify(frames)
      expect(written).toContain('请先阅读 Conclave 分叉记录')
      expect(written).not.toContain('移交')
      // The copied chat is still the branch's own history.
      expect(store.messages(fork.id).filter((message) => message.role === 'user').map((message) => message.text)).toEqual(['first'])
    })

    it('forks before the first message afresh, with nothing to resume', async () => {
      const source = await twoTurns()
      const stage = stageOf(source.id)
      const first = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'first')!
      const fork = await service.fork(source.id, stage.id, first.id)
      await settle()
      const args = daemon.spawns.at(-1)!.args
      expect(args).toContain('--session-id')
      expect(args).not.toContain('--resume')
      expect(userTexts(fork.id)).toEqual([])
      expect(JSON.stringify(daemon.written(service.get(fork.id).sessionId ?? ''))).not.toContain('移交文件')
    })

    it('refuses a turn still going, a message it cannot find, and a task\'s conversation', async () => {
      const source = await service.create('claude', [])
      const stage = stageOf(source.id)
      daemon.reply = () => {}
      await service.send(source.id, 'slow')
      await settle()
      const slow = service.chatPage(source.id).items.find((item) => item.kind === 'user' && item.text === 'slow')!
      await expect(service.fork(source.id, stage.id, 'c:nothing:0')).rejects.toMatchObject({ reason: 'chat-item-not-found' })
      await expect(service.fork(source.id, randomUUID(), slow.id)).rejects.toMatchObject({ reason: 'stage-not-found' })
      // The user message itself can be forked before; nothing after it can.
      const fork = await service.fork(source.id, stage.id, slow.id)
      expect(userTexts(fork.id)).toEqual([])
      const task = store.create('claude', root, [root], randomUUID(), {}, { id: 'task-1', title: 'Dark mode' })
      await expect(service.fork(task.id, stage.id, slow.id)).rejects.toMatchObject({ reason: 'task-conversation' })
    })
  })

  it('settles a wait for the turn on the chat items, not on its timeout', async () => {
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [root])
    const since = Date.now()
    await service.send(created.id, 'build it')
    await settle()
    let settled: boolean | null = null
    const waiting = service.waitForTurn(created.id, since, 10_000).then((ok) => { settled = ok; return ok })
    await settle()
    expect(settled).toBeNull()
    // The agent finishes; the items resolve the wait without the deadline passing.
    echo(created.sessionId!, 'build it')
    await expect(waiting).resolves.toBe(true)
    expect(settled).toBe(true)
    daemon.reply = echo
  })

  it('gives up a wait for a turn that never comes at its deadline', async () => {
    const echo = daemon.reply
    daemon.reply = () => {}
    const created = await service.create('claude', [root])
    await expect(service.waitForTurn(created.id, Date.now(), 30)).resolves.toBe(false)
    daemon.reply = echo
  })

  it('keeps updatedAt at the last real turn across idle release, continue and archive', async () => {
    let clock = 1_796_900_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const created = await service.create('claude', [root])
      clock += 10_000
      await service.send(created.id, 'first')
      await settle()
      const afterTurn = service.get(created.id).updatedAt
      const turn = service.chatPage(created.id).items.findLast((item) => item.kind === 'turn')
      expect(turn?.at).toBe(afterTurn)

      clock += 35 * 60_000
      expect(await service.releaseIdle(clock)).toBe(1)
      expect(service.get(created.id)).toMatchObject({ sessionId: null, updatedAt: afterTurn })

      clock += 10 * 60_000
      await service.continue(created.id)
      expect(service.get(created.id)).toMatchObject({ sessionId: expect.any(String), updatedAt: afterTurn })

      clock += 5 * 60_000
      const archived = await service.setArchived(created.id, true)
      expect(archived).toMatchObject({ sessionId: null, archivedAt: clock, updatedAt: afterTurn })
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('advances updatedAt during long turns and stamps terminal turns even without assistant text', async () => {
    let clock = 1_796_900_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const echo = daemon.reply
    daemon.reply = () => {}
    try {
      const created = await service.create('claude', [root])
      clock += 5_000
      await service.send(created.id, 'long job')
      await settle()
      const sentAt = service.get(created.id).updatedAt
      expect(sentAt).toBe(clock)

      clock += 2 * 60_000
      const toolAt = clock
      daemon.emit(created.sessionId!, {
        type: 'assistant', uuid: 'u-tool-1',
        message: { id: 'm-tool-1', content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'a.ts' } }] },
        parent_tool_use_id: null
      })
      await settle()
      expect(service.get(created.id).updatedAt).toBe(toolAt)

      clock += 20_000
      daemon.emit(created.sessionId!, {
        type: 'assistant', uuid: 'u-tool-2',
        message: { id: 'm-tool-2', content: [{ type: 'tool_use', id: 'tool-2', name: 'Read', input: { file_path: 'b.ts' } }] },
        parent_tool_use_id: null
      })
      await settle()
      expect(service.get(created.id).updatedAt).toBe(toolAt)

      clock += 10_000
      const endAt = clock
      daemon.emit(created.sessionId!, { type: 'result', subtype: 'error_during_execution', is_error: true, result: '', duration_ms: 150_000 })
      await settle()
      expect(service.get(created.id).updatedAt).toBe(endAt)
      const turn = service.chatPage(created.id).items.findLast((item) => item.kind === 'turn')
      expect(turn).toMatchObject({ state: 'failed', at: endAt })
    } finally {
      daemon.reply = echo
      nowSpy.mockRestore()
    }
  })

})
