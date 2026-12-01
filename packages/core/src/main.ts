import { WorkflowCatalog } from './workflow-catalog'
import { WorkflowServices } from './workflow-services'
import { RunEngine } from './run-engine'
import { PeerBus } from './peer-bus'
import { NodeMesh } from './node-mesh'
import { AgentCliMaintenance } from './agent-cli-maintenance'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { AGENT_KINDS, agentDescriptor, PROTOCOL_VERSION, quotaVerdict, usageAccount, usageReadable, type AgentKind, type AgentUsage, type ChatItem } from '@conclave/protocol'
import packageJson from '../package.json' with { type: 'json' }
import { readCoreEndpoint, removeCoreEndpoint, conclavePaths, writeCoreEndpoint } from '@conclave/protocol/node'
import { adapterOf } from './agents'
import { EnvironmentService } from './environment-check'
import { AgentRunStore } from './agent-run-store'
import { ChatTurnStore } from './chat-turn-store'
import { SmallModelStore } from './small-model-store'
import { CheckpointStore } from './checkpoint-store'
import { openSharedDatabase } from './sqlite-transaction'
import { OutboxStore } from './outbox-store'
import { OutboxWorker } from './outbox-worker'
import { AcpRegistryService } from './acp-registry'
import { AttachmentStore } from './attachment-store'
import { AttachmentUploads } from './attachment-uploads'
import { CredentialStore } from './credential-store'
import { DaemonClient } from './daemon-client'
import { PluginService } from './plugin-service'
import { ProjectStar } from './project-star'
import { createRpcHandlers } from './rpc-handlers'
import { SessionImports } from './session-imports'
import { startRpcServer, type RpcServer } from './rpc-server'
import { TaskService } from './task-service'
import { TaskContractStore } from './task-contract-store'
import { CommandCheckProvider } from './command-check'
import { CheckRunner } from './check-runner'
import { HiddenTestProvider } from './hidden-test-provider'
import { RedFirstProvider } from './red-first'
import { FlowService } from './flow-service'
import { TestAuthorService } from './test-author'
import { ReplannerService } from './replanner'
import { PlannerService } from './planner-service'
import { FlowStore } from './flow-store'
import { ProjectRegistry } from './project-registry'
import { GitFavoriteStore } from './git-favorite-store'
import { TaskStore } from './task-store'
import { WorkbenchStore } from './workbench-store'
import { CapabilityNode } from './capability-node'
import { CapabilityRuns } from './capability-runs'
import { readCapabilityNodes } from './capability-runs-remote'
import { UsageLimitResumes } from './usage-limit-resume'
import { ScheduleService } from './schedule-service'
import { RoutineService } from './routine-service'
import { UsageService } from './usage-service'
import { UsageAnalytics } from './usage-analytics'
import type { ScanRoot } from './usage-scan'
import { UsageAutomation } from './usage-automation'
import { cursorHistoryReader } from './cursor-usage-history'
import { warmAccount } from './quota-warmup'
import type { ResetCreditUse, UsageSource } from './usage-source'
import { conclaveChatMcpServer, userMcpServer } from './conclave-mcp-server'
import { SourceConfigStore } from './source-config'
import { LoginFlows } from './source-login-flow'
import { migrateLegacyJira } from './source-migration'
import { SourceService } from './source-service'
import { builtinSourceProviders } from './sources'
import { ConversationStore } from './conversation-store'
import { ConversationService } from './conversation-service'
import { NativeSessionRunner } from './native-session-runner'
import { TerminalCommandStore } from './terminal-commands'
import { ChatCommandStore } from './chat-commands'
import { ShellPrompt } from './shell-prompt'
import { TerminalService } from './terminal-service'
import { ProjectConfigStore } from './project-config'
import { WorktreeSetup } from './worktree-setup'
import { WorktreeService } from './worktree-service'
import { AwakeConfigStore } from './awake-config'
import { ComputerAwakeService } from './computer-awake-service'
import { ChatSettingsStore } from './chat-settings'
import { ConversationAutoArchive } from './conversation-auto-archive'
import { ResetAnnouncements } from './reset-announcements'
import { SkillsLibrary } from './skills-library'
import { McpServerStore } from './mcp-servers'
import { ModelProviderStore } from './model-providers'
import { AgentAccountStore } from './agent-accounts'
import { knowledgeBaseSkills } from './skills-recommended'
import { WireLog } from './wire-log'
import { timestampConsole } from './log-timestamps'
import { useSystemProxy } from './system-proxy'

timestampConsole()
await useSystemProxy()
const paths = conclavePaths()
await mkdir(paths.home, { recursive: true, mode: 0o700 })
await mkdir(paths.worktrees, { recursive: true })
await mkdir(paths.attachments, { recursive: true, mode: 0o700 })
await mkdir(paths.sessions, { recursive: true, mode: 0o700 })
await mkdir(paths.skills, { recursive: true, mode: 0o700 })

// TaskStore first: its migrations create every table the other stores read.
const sharedDb = openSharedDatabase(paths.database)
const store = new TaskStore(sharedDb)
const workbenches = new WorkbenchStore(paths.database)
const capabilityNodes = await readCapabilityNodes(path.join(paths.home, 'workbench-nodes.json')).catch((error: Error) => {
  console.error('[conclave-core]', error.message)
  return null
})
const capabilityRuns = new CapabilityRuns(store, workbenches, () => new CapabilityNode(path.join(paths.home, 'capability-node')), capabilityNodes)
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
const outbox = new OutboxStore(sharedDb)
const outboxWorker = new OutboxWorker(outbox)
const attachments = new AttachmentStore(paths.attachments)
let server: RpcServer | null = null
let flows: FlowService | null = null
let awake: ComputerAwakeService | null = null
const refreshAwake = () => awake?.refresh(conversations.workingCount(), schedules.openCount())

const notifyChatItems = (conversationId: string, items: ChatItem[]) =>
  [...(server?.connections ?? [])].filter((c) => c.watching.has(conversationId)).forEach((c) => c.notify('conversations.chatItems', { conversationId, items }))

const wire = new WireLog(paths.sessions, (conversationId, stageId, entries) =>
  [...(server?.connections ?? [])].filter((c) => c.wiring.has(conversationId)).forEach((c) => c.notify('debug.wireEntries', { conversationId, stageId, entries }))
)

// Built before the task service, which runs its chat tasks in it; each hands the other its events.
const conversations: ConversationService = new ConversationService(
  conversationsStore, daemon, paths.sessions,
  (event) => {
    const watchers = (id: string) => [...(server?.connections ?? [])].filter((c) => c.watching.has(id))
    if (event.type === 'changed') {
      server?.broadcast('conversations.changed', { conversation: event.conversation })
      // A task's conversation says whether its agent waits on the user.
      service.chatChanged(event.conversation)
      schedules.conversationChanged(event.conversation)
      routines.conversationChanged(event.conversation)
      refreshAwake()
    } else if (event.type === 'deleted') {
      server?.broadcast('conversations.deleted', { id: event.id })
      smallModels.interruptConversation(event.id)
      schedules.conversationDeleted(event.id)
      sources.tasksChanged()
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
      routines.observe(event.conversationId, event.items)
      flows?.observe(event.conversationId, event.items)
      notifyChatItems(event.conversationId, limits.decorate(smallModels.decorate(event.items)))
    } else if (event.type === 'planApproved') {
      service.recordPlan(event.taskId, event.plan)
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
  (id) => conclaveChatMcpServer(paths.home, id, { history: chatSettings.current().readHistory, peer: peers.binding(id) }),
  paths.worktrees,
  wire
)
conversations.setCheckpoints(checkpoints)

const service = new TaskService(
  store,
  projects,
  paths.worktrees,
  (event) => {
    if (event.type === 'changed') {
      server?.broadcast('tasks.changed', { task: event.task })
      schedules.taskChanged(event.task)
      refreshAwake()
    } else {
      server?.broadcast('tasks.deleted', { id: event.id })
      schedules.taskDeleted(event.id)
      sources.tasksChanged()
    }
  },
  attachments,
  conversations,
  runs
)

const taskContracts = new TaskContractStore(paths.database)
service.setTaskContracts(taskContracts)
service.setWorkbenches(workbenches)
conversations.setWorkbenches(workbenches)

const sourceConfig = new SourceConfigStore(paths.sourcesConfig)
const credentials = new CredentialStore(paths.credentials)
await sourceConfig.load()
await credentials.load()
await migrateLegacyJira(paths.legacyJiraConfig, sourceConfig, credentials).catch((error: unknown) =>
  console.error('[conclave-core] migrating jira.json failed; it stays in place:', error)
)
const builtinSources = builtinSourceProviders({ config: sourceConfig, credentials })
const sources = new SourceService(builtinSources, sourceConfig, credentials, new LoginFlows(), service, store, attachments, {
  inboxChanged: (inbox) => server?.broadcast('sources.inboxChanged', { inbox }),
  listChanged: (list) => server?.broadcast('sources.listChanged', { sources: list })
})
sources.setConversations(conversations)
sources.setWorkbenches(workbenches)

const plugins = new PluginService(path.join(paths.home, 'plugins'), packageJson.version, sources, sourceConfig, builtinSources,
  (list) => {
    server?.broadcast('plugins.changed', { plugins: list })
    workbenches.notifyChanged()
  })
workbenches.setPluginProvider(() => plugins.list())
workbenches.onChange(() => server?.broadcast('workbenches.changed', workbenches.list()))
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
    return source(home, modelProviders.list().filter((provider) => provider.agents.includes(kind)).flatMap((provider) => {
      const resolved = modelProviders.resolve(provider.id)
      return resolved ? [resolved] : []
    }))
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
  tasks: {
    get: (id) => store.get(id),
    autoRuns: () => store.list('pending').filter((task) => task.autoRun),
    disableAutoRun: (id) => { service.update({ id, autoRun: false }) },
    scheduleBlocker: (id) => service.scheduleBlocker(id),
    start: (id, allowBypass, unattended) => service.start(id, allowBypass, unattended),
    resumeChat: (id, allowBypass) => service.resumeChat(id, allowBypass)
  },
  conversations,
  usage: standingUsage,
  mode: () => chatSettings.current().unattendedMode,
  emit: (runs) => {
    server?.broadcast('schedules.changed', { runs })
    refreshAwake()
  },
  limitChanged: (conversationId, limit) => limits.announce(conversationId, limit),
  routines: {
    pass: () => routines.pass(),
    get: (id) => routines.get(id),
    pickAgent: (routine) => routines.pickAgent(routine),
    runChanged: (run) => routines.runChanged(run)
  }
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
// Makes the scheduler's runs for what comes due; built after it, called only from its passes.
const routines = new RoutineService(paths.database, {
  schedules,
  conversations,
  usage: standingUsage,
  emit: (list) => server?.broadcast('routines.changed', { routines: list })
})

const terminals = new TerminalService(paths.database, daemon, (list) => server?.broadcast('terminals.changed', { terminals: list }), Date.now, new ShellPrompt(path.join(paths.home, 'shell')))

const hiddenTests = new HiddenTestProvider(terminals)
flows = new FlowService(new FlowStore(sharedDb), service, conversations, {
  changed: (flow) => {
    server?.broadcast('flows.changed', { flow })
  }
}, new TestAuthorService(conversations), new RedFirstProvider(hiddenTests), new ReplannerService(conversations), new PlannerService(conversations), { store: outbox, worker: outboxWorker })


conversations.setNativeDeletion({
  adapter: (agent) => adapterOf(agent).nativeSessions,
  executor: new NativeSessionRunner(daemon, undefined, undefined, (agent, session) => conversations.cleanupNative(agent, session), (agent, session, processSessionId) => conversations.registerNative(agent, session, processSessionId)),
  home: (agent, account) => account ? accounts.home(agent, account) : undefined
}, (id) => terminals.stopForConversation(id))
// Looked for where the daemon looks: it was started with the same PATH as core.
const environment = new EnvironmentService({
  pathEnv: process.env.PATH ?? '',
  platform: process.platform,
  signedIn,
  changed: (environment) => server?.broadcast('system.environmentChanged', { environment })
})
// A flow may switch only to agents this machine can actually run with an account; the task's own
// agent stays first even when it is missing, so a start still reports why.
flows?.setAvailableAgents(async () => {
  const found = await environment.check()
  return AGENT_KINDS.filter((agent) => found.checks.some((check) => check.tool === agent && check.status !== 'missing' && !check.problem && check.signedIn === true))
})

const cliMaintenance = new AgentCliMaintenance(paths.database, {
  environment, daemon, terminals,
  changed: (status) => server?.broadcast('system.agentCliChanged', { status }),
  invalidate: async (agent) => { conversations.invalidateCli(agent); await accounts.refresh(agent) }
})

terminals.onBeforeCloseUpgrade(() => cliMaintenance.reconcile())

const accounts = new AgentAccountStore(paths.agentAccounts, paths.agentAccountHomes, {
  signIn: (argv, env, title, agent) => terminals.signIn(argv, env, title, agent),
  waitForExit: (id) => terminals.waitForExit(id),
  processes: async () => (await daemon.request('list', {})).sessions,
  accountChanged: (agent, id, removed) => {
    conversations.invalidateCli(agent)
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
service.setWorktreeSetup(worktreeSetup)
service.setCheckRunner(new CheckRunner(new CommandCheckProvider(terminals), worktreeSetup, hiddenTests))
conversations.setWorktreeSetup(worktreeSetup)
const terminalCommands = new TerminalCommandStore(paths.database, (commands) => server?.broadcast('terminalCommands.changed', { commands }))
const chatCommands = new ChatCommandStore(paths.database, (commands) => server?.broadcast('chatCommands.changed', { commands }))
const worktrees = new WorktreeService(paths.worktrees, service, () => server?.broadcast('worktrees.changed', {}), conversations)
awake = new ComputerAwakeService(daemon, new AwakeConfigStore(paths.awakeConfig), (status) =>
  server?.broadcast('system.awakeChanged', { status })
)
const chatSettings = new ChatSettingsStore(paths.chatSettings, (settings) => {
  conversations.setPromptSuggestions(settings.promptSuggestions)
  conversations.setTitleNaming(settings.titleNaming ?? 'off')
  conversations.setKnowledgeBase(settings.knowledgeBase ?? null)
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
    conversationsStore.pruneFinishedRoutines(cutoff)
    conversationsStore.optimizeDatabase()
  }
)
// Before the daemon connects: a chat stage it still runs is taken back with these settings.
const skills = new SkillsLibrary(paths.skills, (repos) => server?.broadcast('skills.changed', { repos: [...repos] }), { legacySkills: () => knowledgeBaseSkills(chatSettings.current().knowledgeBase ?? null) })
await skills.load()
const mcpServers = new McpServerStore(paths.mcpServers, credentials, (servers) => server?.broadcast('mcpServers.changed', { servers: [...servers] }))
await mcpServers.load()
const modelProviders = new ModelProviderStore(paths.modelProviders, credentials, (providers) => server?.broadcast('modelProviders.changed', { providers }))
await modelProviders.load()
conversations.setModelProviders(modelProviders)
// Handed through Conclave's launcher, so no secret is in an agent's command line or Conclave's logs.
conversations.setUserMcpProvider((agent, readOnly, selected) => agentDescriptor(agent).capabilities.userMcp ? mcpServers.forAgent(agent).filter((server) => selected == null || selected.includes(server.name)).map((server) => userMcpServer(paths.home, server, readOnly)) : [])
// Explicit activation takes precedence over the legacy, knowledge-base-provided selection.
conversations.setSkillsProvider(async (agent, selected) => {
  if (!agentDescriptor(agent).capabilities.skills) return null
  const bundle = await (selected == null ? skills.bundleForAgent(agent) : skills.bundleFor(selected))
  return bundle ? { dir: bundle.dir } : null
})
const catalog = new WorkflowCatalog(sharedDb)
const mesh = new NodeMesh(sharedDb, paths.home, { credential: key => credentials.get('node', key)?.payload.token })
const runChanged = (runId: string) => server?.broadcast('runs.changed', { runId })
const runEngine = new RunEngine(sharedDb, mesh, conversations, paths.home, runChanged)
worktrees.setRunWorktreeUsage(dir => runEngine.usesWorktree(dir))
const peers = new PeerBus(outbox, outboxWorker, conversations, paths.sessions, path.join(paths.home, 'peer-artifacts'), runChanged,
  (stepRunId, reason) => runEngine.failPeerAttempt(stepRunId, reason))
const workflowServices = new WorkflowServices(catalog, mesh, runEngine, peers,
  (entity, id) => server?.broadcast('workbenchV2.changed', { entity, id }))
const initialChatSettings = await chatSettings.load()
conversations.setPromptSuggestions(initialChatSettings.promptSuggestions)
conversations.setTitleNaming(initialChatSettings.titleNaming)
conversations.setKnowledgeBase(initialChatSettings.knowledgeBase)
conversations.setCapacity(initialChatSettings, () => { void schedules.tick() })
wire.setEnabled(initialChatSettings.wireLog)

daemon.onEvent((event) => {
  const { sessionId } = event
  const attached = [...(server?.connections ?? [])].filter((c) => c.attached.has(sessionId))
  if (event.event === 'data') {
    conversations.handleData(event)
    attached.forEach((c) => c.notify('sessions.data', { sessionId, data: event.data, offset: event.offset }))
  } else if (event.event === 'exit') {
    const installation = terminals.list().some((terminal) => terminal.sessionId === sessionId && !terminal.conversationId && terminal.command)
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
      await cliMaintenance.reconcile(sessions)
      await conversations.reconcile(sessions, listedAt)
      peers.recover()
      runEngine.startScheduler()
      await conversations.recoverDeletions()
      conversations.recoverInitialMessages()
      await smallModels.recoverHelpers({ stages: () => conversations.chatStageRefs(), items: (id, stageId) => conversations.stageChatItems(id, stageId) })
      terminals.reconcile(sessions)
      await flows?.reconcile()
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
    handlers: createRpcHandlers(service, conversations, projects, gitFavorites, daemon, usage, sources, {
      store: attachments,
      uploads: new AttachmentUploads(attachments)
    }, terminals, worktrees, awake, terminalCommands, limits, runs, turns, chatSettings, environment, schedules, chatCommands, routines, wire, () => server?.broadcast('git.changed', {}), plugins, skills, mcpServers, smallModels, projectConfigs, modelProviders, sessionImports, accounts, cliMaintenance, analytics, automation, new ProjectStar(sources), flows ?? undefined, workbenches, acpRegistry, capabilityRuns, workflowServices)
  })
} catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
    const existing = await readCoreEndpoint(paths.home).catch(() => null)
    const owner = existing?.pid ? ` (existing Core PID ${existing.pid} in ${paths.home})` : ''
    console.error(`[conclave-core] port ${targetPort} is already in use${owner}. Run \`pnpm stop\` first, or set CONCLAVE_PORT / CONCLAVE_HOME.`)
    await capabilityRuns.close()
    taskContracts.close()
    workbenches.close()
    store.close()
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
capabilityRuns.recover()
workflowServices.triggers.start()
const peerTimer = setInterval(() => peers.sweep(), 1000)
peerTimer.unref()
daemon.start()
await awake.start()
refreshAwake()
usage.start()
analytics.start()
automation.start()
announcements.start()
routines.start()
schedules.start()
autoArchive.start()
environment.start()
refreshAwake()
// Stages that ended before turns were kept, counted once in the background.
void turns.catchUp().catch((error: unknown) => console.error('[conclave-core] counting earlier chat turns failed:', error))
void analytics.catchUp((stage) => conversations.stageChatItems(stage.conversationId, stage.id), smallModels.endedSince(0))
  .catch((error: unknown) => console.error('[conclave-core] rebuilding usage history failed:', error))
sources.start()
// Idle chat agents are checked for once a minute, so one goes within a minute of its limit.
setInterval(() => void conversations.releaseIdle(), 60_000).unref()
setInterval(() => flows?.tick(), 30_000).unref()
// Wire logs are for looking at soon after: a week on, they go.
wire.prune()
setInterval(() => wire.prune(), 6 * 60 * 60_000).unref()
const lan = (await import('./rpc-server')).getLanIp()
console.log(`[conclave-core] listening on ${targetHost}:${server.port} (home ${paths.home})`)
console.log(`[conclave-core] Local:   http://127.0.0.1:${server.port}/conclave?token=${token}`)
if (lan && (targetHost === '0.0.0.0' || targetHost === lan)) {
  console.log(`[conclave-core] Network: http://${lan}:${server.port}/conclave?token=${token}`)
}
console.log(`[conclave-core] Dev UI:  http://127.0.0.1:5173/?port=${server.port}&token=${token}`)

let shuttingDown = false
async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return
  }
  shuttingDown = true
  clearInterval(peerTimer)
  workflowServices.triggers.stop()
  await runEngine.stopScheduler()
  conversations.closeInitialMessages()
  announcements.stop()
  await schedules.stop()
  await automation.close()
  await usage.stop()
  await analytics.close()
  routines.stop()
  autoArchive.stop()
  flows?.close()
  await capabilityRuns.close()
  await outboxWorker.close()
  sources.stop()
  await plugins.close()
  await sources.pause(sources.list().map((source) => source.provider))
  awake?.stop()
  cliMaintenance.close()
  daemon.stop()
  await server?.close()
  await removeCoreEndpoint(process.pid)
  taskContracts.close()
  workbenches.close()
  store.close()
  conversationsStore.close()
  runs.close()
  turns.close()
  smallModels.close()
  projects.close()
  gitFavorites.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
