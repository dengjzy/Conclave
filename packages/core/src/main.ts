import { CoreNodeFederation } from './core-node-federation'
import { FederatedRoutes } from './federated-routes'
import { NodeRegistry } from './node-registry'
import { SpaceStore } from './space-store'
import { migrateCoreDatabase } from './core-database'
import { AgentCliMaintenance } from './agent-cli-maintenance'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { AGENT_KINDS, DEFAULT_SPACE_ID, agentDescriptor, isAgentKind, PROTOCOL_VERSION, quotaVerdict, usageAccount, usageReadable, type AgentKind, type AgentUsage, type ChatItem } from '@conclave/protocol'
import packageJson from '../package.json' with { type: 'json' }
import { readCoreEndpoint, removeCoreEndpoint, conclavePaths, writeCoreEndpoint } from '@conclave/protocol/node'
import { adapterOf } from './agents'
import { buildInfo, resolveBuildInfo } from './build-info'
import { decideSelfReload, markPendingRestart, selfReloadInterval, selfReloadSupervised } from './self-reload'
import { pathEnvKey, resolveAugmentedRuntimePath } from './runtime-path'
import { EnvironmentService } from './environment-check'
import { AgentRunStore } from './agent-run-store'
import { ChatTurnStore } from './chat-turn-store'
import { SmallModelStore } from './small-model-store'
import { CheckpointStore } from './checkpoint-store'
import { openSharedDatabase } from './sqlite-transaction'
import { AcpRegistryService } from './acp-registry'
import { AttachmentStore } from './attachment-store'
import { AttachmentUploads } from './attachment-uploads'
import { CredentialStore } from './credential-store'
import { DaemonClient } from './daemon-client'
import { PluginService } from './plugin-service'
import { createRpcHandlers } from './rpc-handlers'
import { createLineEntry, scanLineInbox } from './line-bridge'
import { Rejection } from './rejection'
import { SessionImports } from './session-imports'
import { startRpcServer, type RpcServer } from './rpc-server'
import { ProjectRegistry } from './project-registry'
import { GitFavoriteStore } from './git-favorite-store'
import { UsageLimitResumes } from './usage-limit-resume'
import { ScheduleService } from './schedule-service'
import { UsageService } from './usage-service'
import { UsageAnalytics } from './usage-analytics'
import type { ScanRoot } from './usage-scan'
import { UsageAutomation } from './usage-automation'
import { cursorHistoryReader } from './cursor-usage-history'
import { warmAccount } from './quota-warmup'
import type { ResetCreditUse, UsageSource } from './usage-source'
import { conclaveChatMcpServer, userMcpServer } from './conclave-mcp-server'
import { SourceConfigStore } from './source-config'
import { ConversationStore } from './conversation-store'
import { ConversationService } from './conversation-service'
import { NativeSessionRunner } from './native-session-runner'
import { TerminalCommandStore } from './terminal-commands'
import { ChatCommandStore } from './chat-commands'
import { ShellPrompt } from './shell-prompt'
import { TerminalService } from './terminal-service'
import { ProjectConfigStore } from './project-config'
import { WorktreeSetup } from './worktree-setup'
import { archivedCheckouts, hasUnfinishedAllocation } from './worktree-bindings'
import { WorktreeService } from './worktree-service'
import { AwakeConfigStore } from './awake-config'
import { ComputerAwakeService } from './computer-awake-service'
import { ChatSettingsStore } from './chat-settings'
import { ConversationAutoArchive } from './conversation-auto-archive'
import { ResetAnnouncements } from './reset-announcements'
import { SkillsLibrary } from './skills-library'
import { McpServerStore } from './mcp-servers'
import { AgentAccountStore } from './agent-accounts'
import { WireLog } from './wire-log'
import { timestampConsole } from './log-timestamps'
import { useSystemProxy } from './system-proxy'

timestampConsole()
await useSystemProxy()
const runningBuild = buildInfo()
const paths = conclavePaths()
await mkdir(paths.home, { recursive: true, mode: 0o700 })
await mkdir(paths.worktrees, { recursive: true })
await mkdir(paths.attachments, { recursive: true, mode: 0o700 })
await mkdir(paths.sessions, { recursive: true, mode: 0o700 })
await mkdir(paths.skills, { recursive: true, mode: 0o700 })

const sharedDb = openSharedDatabase(paths.database)
migrateCoreDatabase(sharedDb)
const projects = new ProjectRegistry(paths.database)
const gitFavorites = new GitFavoriteStore(paths.database)
const daemon = new DaemonClient(paths.daemonSocket)
const conversationsStore = new ConversationStore(paths.database)
const runs = new AgentRunStore(paths.database)
// Reads its turns from the conversations, which are built below; nothing is read until they run.
const turns = new ChatTurnStore(paths.database, {
  facts: (id, stageId) => conversations.stageFacts(id, stageId),
  stages: () => conversations.chatStageRefs(),
  items: (id, stageId) => conversations.stageChatItems(id, stageId)
})
const smallModels = new SmallModelStore(paths.database)
smallModels.recoverQuick()
const checkpoints = new CheckpointStore(sharedDb)
const attachments = new AttachmentStore(paths.attachments)
let server: RpcServer | null = null
let awake: ComputerAwakeService | null = null
const refreshAwake = () => awake?.refresh(conversations.workingCount(), schedules.openCount())

const notifyChatItems = (conversationId: string, items: ChatItem[]) =>
  [...(server?.connections ?? [])].filter((c) => c.watching.has(conversationId)).forEach((c) => c.notify('conversations.chatItems', { conversationId, items }))

const wire = new WireLog(paths.sessions, (conversationId, stageId, entries) =>
  [...(server?.connections ?? [])].filter((c) => c.wiring.has(conversationId)).forEach((c) => c.notify('debug.wireEntries', { conversationId, stageId, entries }))
)

const conversations: ConversationService = new ConversationService(
  conversationsStore, daemon, paths.sessions,
  (event) => {
    const watchers = (id: string) => [...(server?.connections ?? [])].filter((c) => c.watching.has(id))
    if (event.type === 'changed') {
      server?.broadcast('conversations.changed', { conversation: event.conversation })
      schedules.conversationChanged(event.conversation)
      refreshAwake()
    } else if (event.type === 'catalogChanged') {
      server?.broadcast('conversations.chatCatalogChanged', { agent: event.agent, catalog: event.catalog })
    } else if (event.type === 'gitChanged') {
      server?.broadcast('git.changed', {})
    } else if (event.type === 'deleted') {
      server?.broadcast('conversations.deleted', { id: event.id })
      smallModels.interruptConversation(event.id)
      schedules.conversationDeleted(event.id)
    }
    else if (event.type === 'prompt') {
      const helper = conversations.get(event.conversationId)
      if (helper.helperOf) smallModels.begin({
        id: `${event.stageId}/turn:${event.ref}`, kind: 'helper', agent: helper.agent,
        model: helper.chatOptions?.model ?? null, conversationId: helper.id,
        baseline: conversations.costBaseline(helper.helperOf),
        unpriced: Boolean(conversations.stages(helper.id).find((stage) => stage.id === event.stageId)?.route)
      })
    } else if (event.type === 'chatItems') {
      limits.observe(event.conversationId, event.items)
      turns.observe(event.conversationId, event.items)
      smallModels.observe(event.items)
      for (const id of new Set(event.items.map((item) => item.stageId))) {
        const stage = conversationsStore.stage(id)
        if (stage) analytics.observe(stage, event.items.filter((item) => item.stageId === id))
      }
      notifyChatItems(event.conversationId, limits.decorate(smallModels.decorate(event.items)))
    } else if (event.type === 'usage') {
      usage.report(event.agent, event.account, event.report)
    } else {
      const { conversationId, stageId, itemId, append } = event
      watchers(conversationId).forEach((c) => c.notify('conversations.chatDelta', { conversationId, stageId, itemId, append }))
    }
  },
  projects,
  attachments,
  // Read at each agent start, so turning history off holds from the next start.
  (id) => conclaveChatMcpServer(paths.home, id, { history: chatSettings.current().readHistory }),
  paths.worktrees,
  wire
)
conversations.setCheckpoints(checkpoints)

const sourceConfig = new SourceConfigStore(paths.sourcesConfig)
const credentials = new CredentialStore(paths.credentials)
await sourceConfig.load()
await credentials.load()
const plugins = new PluginService(path.join(paths.home, 'plugins'), packageJson.version, sourceConfig,
  (list) => server?.broadcast('plugins.changed', { plugins: list }))
await plugins.load()

const usageSources: Partial<Record<AgentKind, UsageSource>> = {}
const resetCreditUses: Partial<Record<AgentKind, ResetCreditUse>> = {}
const signedIn: Partial<Record<AgentKind, () => Promise<boolean>>> = {}
for (const kind of AGENT_KINDS) {
  const adapter = adapterOf(kind)
  const source = adapter.usage
  if (source) usageSources[kind] = async (home) => {
    const account = accounts.homes().find((entry) => entry.agent === kind && entry.home === home)
    if (account) await accounts.refreshIdentity(kind, account.id)
    return source(home)
  }
  if (adapter.useResetCredit) resetCreditUses[kind] = adapter.useResetCredit
  const check = adapter.signedIn
  // The account its next process starts on.
  if (check) signedIn[kind] = () => check(accounts.home(kind, accounts.activeOf(kind)))
}

const usage = new UsageService(usageSources, (entry) => {
  server?.connections.forEach((connection) => {
    if (usageReadable(connection.usageKinds, entry)) connection.notify('usage.changed', { usage: entry })
  })
  accounts.notePlan(entry.agent, usageAccount(entry), entry.plan)
  accounts.observeUsage(usage.list(), Date.now())
},
Date.now,
resetCreditUses,
() => accounts.homes()
)
const analytics = new UsageAnalytics(paths.database, {
  roots: () => accounts.homes().flatMap((account): ScanRoot[] => {
    const source = adapterOf(account.agent).usageTranscripts
    return source ? [{ agent: source.format, home: source.home(account.home), ...(source.folders ? { folders: source.folders } : {}) }] : []
  }),
  opencode: () => [process.env.OPENCODE_DB || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode', 'opencode.db')],
  accounts: () => accounts.list(), stages: (session) => conversationsStore.usageStages(session),
  changed: () => server?.broadcast('usage.analyticsChanged', {}), cursor: cursorHistoryReader()
})
usage.decorateWith((entry) => analytics.withRates(entry))
// Each agent's quota as what runs on it next sees it: its active account's, or, every account
// being spent, the one that lifts first, which it will move to then.
const standingUsage = {
  list: () => AGENT_KINDS.flatMap((agent) => {
    const readings = usage.list().filter((entry) => entry.agent === agent)
    const active = readings.find((entry) => usageAccount(entry) === accounts.activeOf(agent))
    if (!active || !accounts.autoSwitching() || quotaVerdict(active, Date.now()).state !== 'exhausted') return active ? [active] : []
    const lifts = (entry: AgentUsage) => quotaVerdict(entry, Date.now()).window?.resetsAt ?? Number.POSITIVE_INFINITY
    const signedIn = new Set(accounts.list().accounts.filter((account) => account.agent === agent && account.signedIn).map((account) => account.id))
    return [readings.filter((entry) => signedIn.has(usageAccount(entry))).reduce((first, entry) => (lifts(entry) < lifts(first) ? entry : first), active)]
  }),
  refresh: async () => { await usage.refresh(); return standingUsage.list() }
}

const schedules = new ScheduleService(paths.database, {
  beforeQuotaWait: (agent) => automation.ensureQuota(agent),
  conversations,
  usage: standingUsage,
  mode: () => chatSettings.current().unattendedMode,
  emit: (runs) => {
    server?.broadcast('schedules.changed', { runs })
    refreshAwake()
  },
  limitChanged: (conversationId, limit) => limits.announce(conversationId, limit),

})
const automation = new UsageAutomation(paths.database, {
  accounts: () => accounts.list(), usage: () => usage.list(), refresh: (agent, account) => usage.readAccount(agent, account),
  switchAccount: (agent, account) => accounts.switchFrom(agent, account, usage.list(), Date.now()),
  consume: (agent, account, request, credit) => usage.useResetCredit(agent, request, credit, account),
  warmup: async (agent, account) => {
    const identity = accounts.list().accounts.find((entry) => entry.agent === agent && entry.id === account)?.email ?? null
    const startedAt = Date.now()
    await warmAccount(daemon, accounts, agent, account, (metering) => analytics.quick({ agent, account, identity, startedAt, metering, unpriced: false }, 'warmup'))
  },
  restored: (agent) => schedules.quotaRestored(agent)
})
// Speaks for the scheduler on the usage-limit cards; built after it, called only once runs change.
const limits = new UsageLimitResumes(schedules, conversations, standingUsage, notifyChatItems, Date.now, (agent, spent) => accounts.switchFrom(agent, spent, usage.list(), Date.now()))
const terminals = new TerminalService(paths.database, daemon, (list) => {
  for (const connection of server?.connections ?? []) {
    if (connection.federated) connection.notify('terminals.changed', { terminals: list })
  }
  federation.emitTerminals()
}, Date.now, new ShellPrompt(path.join(paths.home, 'shell')))

conversations.setNativeDeletion({
  adapter: (agent) => adapterOf(agent).nativeSessions,
  executor: new NativeSessionRunner(daemon, undefined, undefined, (agent, session) => conversations.cleanupNative(agent, session), (agent, session, processSessionId) => conversations.registerNative(agent, session, processSessionId)),
  home: (agent, account) => account ? accounts.home(agent, account) : undefined
}, (id) => terminals.stopForConversation(id))
const environment = new EnvironmentService({
  pathEnv: async () => (await resolveAugmentedRuntimePath())[pathEnvKey(process.env)] ?? '',
  platform: process.platform,
  signedIn,
  changed: (environment, previous) => {
    server?.broadcast('system.environmentChanged', { environment })
    const installed: AgentKind[] = []
    for (const check of environment.checks) {
      if (!isAgentKind(check.tool)) continue
      const last = previous?.checks.find(entry => entry.tool === check.tool)
      if (last && (check.path !== last.path || check.version !== last.version || check.signedIn !== last.signedIn || check.status !== last.status)) {
        conversations.invalidateCli(check.tool)
      }
      if (check.status !== 'missing') installed.push(check.tool)
    }
    conversations.warmCatalogs(installed)
  }
})
function invalidateCli(agent: AgentKind): void {
  conversations.invalidateCli(agent)
  if (environment.cached()?.checks.some(check => check.tool === agent && check.status !== 'missing')) conversations.warmCatalogs([agent])
}
const cliMaintenance = new AgentCliMaintenance(paths.database, {
  environment, daemon, terminals,
  changed: (status) => server?.broadcast('system.agentCliChanged', { status }),
  invalidate: async (agent) => { invalidateCli(agent); await accounts.refresh(agent) }
})

terminals.onBeforeCloseUpgrade(() => cliMaintenance.reconcile())

const accounts = new AgentAccountStore(paths.agentAccounts, paths.agentAccountHomes, {
  signIn: (argv, env, title, agent) => terminals.signIn(argv, env, title, agent),
  waitForExit: (id) => terminals.waitForExit(id),
  processes: async () => (await daemon.request('list', {})).sessions,
  accountChanged: (agent, id, removed) => {
    invalidateCli(agent)
    if (removed) usage.forget(agent, id)
    else void usage.readAccount(agent, id)
    void environment.check(true).catch(() => {})
  },
  changed: (list) => server?.broadcast('accounts.changed', { accounts: list })
})
await accounts.load()
conversations.setAccounts(accounts)
const projectConfigs = new ProjectConfigStore(paths.projectTrust)
const worktreeSetup = new WorktreeSetup(projectConfigs, terminals)
conversations.setWorktreeSetup(worktreeSetup)
const terminalCommands = new TerminalCommandStore(paths.database, (commands) => server?.broadcast('terminalCommands.changed', { commands }))
const chatCommands = new ChatCommandStore(paths.database, (commands) => server?.broadcast('chatCommands.changed', { commands }))
const worktrees = new WorktreeService(paths.worktrees, { list: () => archivedCheckouts(sharedDb) },
  () => server?.broadcast('worktrees.changed', {}), { list: () => conversations.listAll() })
awake = new ComputerAwakeService(daemon, new AwakeConfigStore(paths.awakeConfig), (status) =>
  server?.broadcast('system.awakeChanged', { status })
)
const chatSettings = new ChatSettingsStore(paths.chatSettings, (settings) => {
  conversations.setPromptSuggestions(settings.promptSuggestions)
  conversations.setTitleNaming(settings.titleNaming ?? 'off')
  conversations.setCapacity(settings, () => { void schedules.tick() })
  wire.setEnabled(settings.wireLog ?? false)
  void autoArchive.sweep()
  announcements.settingsChanged()
  server?.broadcast('system.chatSettingsChanged', { settings })
})
const announcements = new ResetAnnouncements(
  () => chatSettings.current().resetAnnouncements,
  (agent, resets) => usage.setGlobalResets(agent, resets)
)
usage.onManualRefresh(() => void announcements.refresh())
const autoArchive = new ConversationAutoArchive(
  () => chatSettings.current().autoArchiveDays,
  (before) => conversationsStore.idleSince(before),
  (id) => conversations.setArchived(id, true),
  Date.now,
  (retentionMs) => {
    const cutoff = Date.now() - retentionMs
    conversationsStore.pruneArchivedMessages(cutoff)
    conversationsStore.optimizeDatabase()
  }
)
// Before the daemon connects: a chat stage it still runs is taken back with these settings.
const skills = new SkillsLibrary(paths.skills, (repos) => server?.broadcast('skills.changed', { repos: [...repos] }))
await skills.load()
const mcpServers = new McpServerStore(paths.mcpServers, credentials, (servers) => server?.broadcast('mcpServers.changed', { servers: [...servers] }))
await mcpServers.load()
// Handed through Conclave's launcher, so no secret is in an agent's command line or Conclave's logs.
conversations.setUserMcpProvider((agent, readOnly, selected) => agentDescriptor(agent).capabilities.userMcp ? mcpServers.forAgent(agent).filter((server) => selected == null || selected.includes(server.name)).map((server) => userMcpServer(paths.home, server, readOnly)) : [])
// Explicit activation takes precedence over the legacy, knowledge-base-provided selection.
conversations.setSkillsProvider(async (agent, selected) => {
  if (!agentDescriptor(agent).capabilities.skills) return { bundle: null, omitted: selected ?? skills.activatedRefsForAgent(agent) }
  const bundle = await (selected == null ? skills.bundleForAgent(agent) : skills.bundleFor(selected))
  return { bundle, omitted: bundle?.missing ?? selected ?? [] }
})
const nodes = new NodeRegistry(sharedDb, key => credentials.get('node', key)?.payload.token)
const spaces = new SpaceStore(sharedDb, nodes)
conversations.setWorkbenches(spaces)
// Read at each agent start from the last discovery, never from a fresh probe.
conversations.setPeerInventory(() => ({
  localAgents: (environment.cached()?.checks ?? []).flatMap((check) => isAgentKind(check.tool) && check.status !== 'missing' ? [check.tool] : []),
  onlineNodes: nodes.list().filter((node) => node.status === 'online' && node.transport.kind === 'core').map((node) => ({ id: node.id, label: node.label }))
}))
const worktreeInUse = (dir: string) => hasUnfinishedAllocation(sharedDb, dir)
worktrees.setRunWorktreeUsage(worktreeInUse)
const nodeChanged = (id: string) => server?.broadcast('workbenchV2.changed', { entity: 'node', id })
const federation = new CoreNodeFederation(nodes, new FederatedRoutes(sharedDb), credentials,
  nodeChanged, (node, status) => nodes.setConnectionStatus(node, status),
  () => server?.connections ?? [], () => terminals.list())
const initialChatSettings = await chatSettings.load()
conversations.setPromptSuggestions(initialChatSettings.promptSuggestions)
conversations.setTitleNaming(initialChatSettings.titleNaming)
conversations.setCapacity(initialChatSettings, () => { void schedules.tick() })
wire.setEnabled(initialChatSettings.wireLog)

daemon.onEvent((event) => {
  const { sessionId } = event
  const attached = [...(server?.connections ?? [])].filter((c) => c.attached.has(sessionId))
  if (event.event === 'data') {
    conversations.handleData(event)
    attached.forEach((c) => c.notify('sessions.data', { sessionId, data: event.data, offset: event.offset }))
  } else if (event.event === 'exit') {
    const installation = terminals.list().some((terminal) => terminal.sessionId === sessionId && !terminal.conversationId && !terminal.maintenance && terminal.command)
    attached.forEach((c) => c.notify('sessions.exit', { sessionId, exitCode: event.exitCode }))
    conversations.handleExit(sessionId, event.exitCode)
    terminals.handleExit(sessionId, event.exitCode)
    if (installation) void environment.check(true).catch((error: unknown) => console.error('[conclave-core] post-install detection failed', error))
    // An agent that ended is when the numbers most likely moved.
    void usage.refresh()
    refreshAwake()
  } else {
    conversations.handleStderr(sessionId, event.data)
  }
})

daemon.onConnect(() => {
  awake?.reconnect()
  const listedAt = Date.now()
  daemon
    .request('list', {})
    .then(async ({ sessions }) => {
      terminals.reconcile(sessions)
      await cliMaintenance.reconcile(sessions)
      await conversations.reconcile(sessions, listedAt)
      await conversations.recoverDeletions()
      conversations.recoverInitialMessages()
      await smallModels.recoverHelpers({ stages: () => conversations.chatStageRefs(), items: (id, stageId) => conversations.stageChatItems(id, stageId) })
      void environment.check(true).catch((error: unknown) => console.error('[conclave-core] agent discovery failed', error))
      // What came due while core or the daemon was away goes now, not at the next tick.
      await schedules.tick()
    })
    .catch((error) => console.error('[conclave-core] reconcile failed', error))
})

let token: string
const tokenFile = path.join(paths.home, 'token')
try {
  const existing = await readFile(tokenFile, 'utf8')
  if (existing && existing.trim().length >= 32) {
    token = existing.trim()
  } else {
    token = randomBytes(32).toString('hex')
    await writeFile(tokenFile, token, { mode: 0o600 })
  }
} catch {
  token = randomBytes(32).toString('hex')
  try {
    await writeFile(tokenFile, token, { mode: 0o600 })
  } catch {}
}

let targetPort = 43551
let targetHost = process.env.CONCLAVE_HOST ?? '0.0.0.0'
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--port' && process.argv[i + 1]) {
    targetPort = Number(process.argv[i + 1])
  }
  if (process.argv[i] === '--host') {
    const next = process.argv[i + 1]
    targetHost = (next && !next.startsWith('-')) ? next : '0.0.0.0'
  }
}
if (process.env.CONCLAVE_PORT) {
  targetPort = Number(process.env.CONCLAVE_PORT)
} else if (process.env.PORT) {
  targetPort = Number(process.env.PORT)
}

const sessionImports = new SessionImports(conversationsStore, conversations, paths.home)
conversations.setSessionImports(sessionImports)
const acpRegistry = new AcpRegistryService(path.join(paths.home, 'tools', 'acp-registry'))
await acpRegistry.load()

try {
  server = await startRpcServer({
    host: targetHost,
    port: targetPort,
    token,
    handlers: createRpcHandlers(conversations, projects, gitFavorites, daemon, usage, {
      store: attachments,
      uploads: new AttachmentUploads(attachments)
    }, terminals, worktrees, awake, terminalCommands, limits, runs, turns, chatSettings, environment, schedules, chatCommands, wire, () => server?.broadcast('git.changed', {}), plugins, skills, mcpServers, smallModels, projectConfigs, sessionImports, accounts, cliMaintenance, analytics, automation, acpRegistry, { nodes, spaces, db: sharedDb, worktreeInUse, changed: (entity, id) => server?.broadcast('workbenchV2.changed', { entity, id }) }, federation, paths.home)
  })
} catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
    const existing = await readCoreEndpoint(paths.home).catch(() => null)
    const owner = existing?.pid ? ` (existing Core PID ${existing.pid} in ${paths.home})` : ''
    console.error(`[conclave-core] port ${targetPort} is already in use${owner}. Run \`pnpm stop\` first, or set CONCLAVE_PORT / CONCLAVE_HOME.`)
    conversationsStore.close()
    runs.close()
    turns.close()
    smallModels.close()
    checkpoints.close()
    projects.close()
    gitFavorites.close()
    sharedDb.close()
    process.exit(1)
  }
  throw error
}
await writeCoreEndpoint({ port: server.port, token, pid: process.pid, protocolVersion: PROTOCOL_VERSION, version: packageJson.version })
let lineInboxScan: Promise<void> | null = null
async function registerInboxLines(): Promise<void> {
  const existing = conversations.listAll()
  const workspaces = new Set([...projects.recent(), ...existing.filter(line => line.archivedAt == null).flatMap(line => line.projectPaths)])
  const registered = new Set(existing.map(line => line.origin?.externalId))
  const defaultAgent = spaces.space(DEFAULT_SPACE_ID).defaultAgent ?? undefined
  for (const workspace of workspaces) {
    for (const request of await scanLineInbox(workspace)) {
      const externalId = request.origin?.externalId
      if (!externalId || registered.has(externalId)) continue
      try {
        await createLineEntry(request, conversations, defaultAgent)
        registered.add(externalId)
      } catch (error) {
        if (!(error instanceof Rejection)) throw error
      }
    }
  }
}
function scanInboxes(): void {
  lineInboxScan ??= registerInboxLines()
    .catch(error => console.error('[conclave-core] line inbox scan failed', error))
    .finally(() => { lineInboxScan = null })
}
const lineInboxTimer = setInterval(scanInboxes, 5_000).unref()
scanInboxes()
daemon.start()
await awake.start()
refreshAwake()
usage.start()
analytics.start()
automation.start()
announcements.start()
schedules.start()
autoArchive.start()
environment.start()
refreshAwake()
// Stages that ended before turns were kept, counted once in the background.
void turns.catchUp().catch((error: unknown) => console.error('[conclave-core] counting earlier chat turns failed:', error))
void analytics.catchUp((stage) => conversations.stageChatItems(stage.conversationId, stage.id), smallModels.endedSince(0))
  .catch((error: unknown) => console.error('[conclave-core] rebuilding usage history failed:', error))
// Idle chat agents are checked for once a minute, so one goes within a minute of its limit.
setInterval(() => void conversations.releaseIdle(), 60_000).unref()
// Wire logs are for looking at soon after: a week on, they go.
wire.prune()
setInterval(() => wire.prune(), 6 * 60 * 60_000).unref()
// A supervised core may hand over to a newer build once nothing is running on it.
const selfReloadEvery = selfReloadInterval()
if (selfReloadEvery > 0) {
  setInterval(() => void checkSelfReload(), selfReloadEvery).unref()
}
const lan = (await import('./rpc-server')).getLanIp()
console.log(`[conclave-core] listening on ${targetHost}:${server.port} (home ${paths.home})`)
console.log(`[conclave-core] Local:   http://127.0.0.1:${server.port}/conclave`)
if (lan && (targetHost === '0.0.0.0' || targetHost === lan)) {
  console.log(`[conclave-core] Network: http://${lan}:${server.port}/conclave`)
}
console.log(`[conclave-core] Dev UI:  http://127.0.0.1:5173/?port=${server.port}`)

let selfReloading = false
async function checkSelfReload(): Promise<void> {
  if (selfReloading) return
  const disk = resolveBuildInfo()
  const decision = decideSelfReload({
    runningCommit: runningBuild.commit,
    diskCommit: disk.commit,
    supervised: selfReloadSupervised(),
    activeSessions: conversations.listAll().filter(conversation => conversation.starting === true ||
      (conversation.chat?.turn ?? 'idle') !== 'idle' ||
      ['accepted', 'starting', 'sending'].includes(conversation.initialMessage?.phase ?? '')).length,
    activeTerminals: terminals.list().filter(terminal => !terminal.exited && !terminal.maintenance).length
  })
  if (!decision.pendingRestart) return
  markPendingRestart()
  if (!decision.exit) return
  selfReloading = true
  console.log(`[conclave-core] build ${disk.commit} is installed and nothing is running; handing over to it`)
  await shutdown()
}

let shuttingDown = false
async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return
  }
  shuttingDown = true
  environment.stop()
  conversations.closeCatalogs()
  clearInterval(lineInboxTimer)
  await lineInboxScan
  conversations.closeInitialMessages()
  announcements.stop()
  await schedules.stop()
  await automation.close()
  await usage.stop()
  await analytics.close()
  autoArchive.stop()
  await plugins.close()
  awake?.stop()
  cliMaintenance.close()
  federation.close()
  daemon.stop()
  await server?.close()
  await conversations.settleGitCheckpoints()
  await removeCoreEndpoint(process.pid)
  conversationsStore.close()
  runs.close()
  turns.close()
  smallModels.close()
  projects.close()
  gitFavorites.close()
  sharedDb.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
