import type { DatabaseSync } from 'node:sqlite'
import type { NodeRegistry } from './node-registry'
import type { SpaceStore } from './space-store'
import { requireNativeModel, retiredRpcHandlers } from './retired-rpc'
import { isCoreNode, type CoreNodeFederation } from './core-node-federation'
import { buildInfo } from './build-info'
import { checkNodeHealth } from './node-health'
import type { AgentCliMaintenance } from './agent-cli-maintenance'
import { suggestForProject } from './project-config-suggest'
import { EMPTY_BASELINE, type SmallModelStore } from './small-model-store'
import { boundBranches } from './worktree-bindings'
import { GitService } from './git-service'
import type { GitFavoriteStore } from './git-favorite-store'
import { randomUUID } from 'node:crypto'
import { CORE_FEATURES, DEFAULT_SPACE_ID, PROTOCOL_VERSION, canReuseConversation, chatReferencesFor, spaceIdOf, upgradeLegacyPermissionMode, type AgentKind, type ChatPermissionMode, type ChatItem, type Conversation, type LineEntryResult, type RpcMethod, type RpcParsedParams, type RpcResult } from '@conclave/protocol'
import { conclaveHome, resolveNativeBinary } from '@conclave/protocol/node'
import packageJson from '../package.json' with { type: 'json' }
import type { AgentRunStore } from './agent-run-store'
import type { ChatTurnStore } from './chat-turn-store'
import type { AttachmentStore } from './attachment-store'
import type { AttachmentUploads } from './attachment-uploads'
import { forwardAttachments } from './federated-attachments'
import type { FederatedRoute } from './federated-routes'
import type { SessionHost } from './daemon-client'
import { findFiles, searchFiles } from './file-search'
import { ConversationFiles, fileScope, type FileScope } from './conversation-files'
import type { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import type { PluginService } from './plugin-service'
import type { Connection, RpcHandlers } from './rpc-server'
import type { UsageLimitResumes } from './usage-limit-resume'
import { readableUsage, type UsageService } from './usage-service'
import type { ConversationService } from './conversation-service'
import type { TerminalCommandStore } from './terminal-commands'
import type { ChatCommandStore } from './chat-commands'
import type { TerminalService } from './terminal-service'
import type { ProjectConfigStore } from './project-config'
import type { WorktreeService } from './worktree-service'
import type { ComputerAwakeService } from './computer-awake-service'
import type { ChatSettingsStore } from './chat-settings'
import type { EnvironmentService } from './environment-check'
import { runAgentSmokeTest } from './agent-smoke-test'
import type { ScheduleService } from './schedule-service'
import { AgentTerminals } from './agent-terminals'
import { AgentCliInstaller } from './agent-cli-installation'
import { dashboardSince, summarizeDashboard } from './dashboard-stats'
import { PortService } from './port-service'
import type { WireLog } from './wire-log'
import { cleanCommitMessage, commitContext, commitMessagePrompt } from './commit-message'
import { QuickRequests } from './quick-request'
import { TranslationService } from './translation-service'
import type { SkillsLibrary } from './skills-library'
import { searchSkills } from './skills-search'
import type { McpServerStore } from './mcp-servers'
import type { AgentAccountStore } from './agent-accounts'
import type { SessionImports } from './session-imports'
import type { UsageAnalytics } from './usage-analytics'
import type { UsageAutomation } from './usage-automation'
import type { AcpRegistryService } from './acp-registry'
import { conversationLineContext, createLineEntry, loadExitActions, runLineExit } from './line-bridge'
import { syncLineIndex } from './line-index'

type ConversationMutation = 'conversations.setAdditionalProjects' | 'conversations.rename' |
  'conversations.setPinned' | 'conversations.setArchived' | 'conversations.setPeerCli' | 'conversations.continue' |
  'conversations.handoff' | 'conversations.stop'
type GitMethod = Extract<RpcMethod, `git.${string}`>
type FileMethod = Extract<RpcMethod, `files.${string}`>
type NodeScope = { nodeId?: string; spaceId?: string }

const OK = { ok: true } as const

function startPermission(agent: AgentKind, mode: ChatPermissionMode | null | undefined, clientBypass?: boolean) {
  return mode && !clientBypass ? upgradeLegacyPermissionMode(agent, mode) : mode ?? undefined
}

export function createRpcHandlers(
  conversations: ConversationService,
  projects: ProjectRegistry,
  gitFavorites: GitFavoriteStore,
  sessions: SessionHost,
  usage: UsageService,
  attachments: { store: AttachmentStore; uploads: AttachmentUploads },
  terminals: TerminalService,
  worktrees: WorktreeService,
  awake: ComputerAwakeService,
  terminalCommands: TerminalCommandStore,
  limits: UsageLimitResumes,
  runs: AgentRunStore,
  turns: ChatTurnStore,
  chatSettings: ChatSettingsStore,
  environment: EnvironmentService,
  schedules: ScheduleService,
  chatCommands: ChatCommandStore,
  wire: WireLog,
  gitChanged: () => void = () => {},
  plugins?: PluginService,
  skills?: SkillsLibrary,
  mcpServers?: McpServerStore,
  smallModels?: SmallModelStore,
  projectConfigs?: ProjectConfigStore,
  sessionImports?: SessionImports,
  accounts?: AgentAccountStore,
  cliMaintenance?: AgentCliMaintenance,
  analytics?: UsageAnalytics,
  automation?: UsageAutomation,
  acpRegistry?: AcpRegistryService,
  topology?: {
    nodes: NodeRegistry
    spaces: SpaceStore
    db: DatabaseSync
    worktreeInUse: (dir: string) => boolean
    changed: (entity: 'node' | 'space', id: string) => void
  },
  federation?: CoreNodeFederation,
  home = conclaveHome()
): RpcHandlers {
  const registry = () => {
    if (!topology) throw new Rejection('node-registry-unavailable')
    return topology
  }
  const acpRegistryService = (): AcpRegistryService => {
    if (!acpRegistry) throw new Rejection('acp-registry-unavailable')
    return acpRegistry
  }
  const maintenance = (): AgentCliMaintenance => {
    if (!cliMaintenance) throw new Rejection('agent-cli-maintenance-unavailable')
    return cliMaintenance
  }
  const git = new GitService({ branches: () => topology ? boundBranches(topology.db) : [], inUse: dir => topology?.worktreeInUse(dir) ?? false }, conversations, gitFavorites, gitChanged)
  const requireProjectConfigs = (): ProjectConfigStore => {
    if (!projectConfigs) throw new Rejection('project-config-unavailable')
    return projectConfigs
  }
  const terminalOpens = new Map<string, number>()
  conversations.setGitGuard((dirs) => git.guardAgent(dirs))
  conversations.setGitPreparation((dirs, run) => git.withRepositories(dirs, run))
  worktrees.setGitRemoval((dirs, run) => git.withRepositoryLock(dirs, run))
  const files = new ConversationFiles((id) => conversations.get(id))
  const quick = new QuickRequests({
    catalog: (agent) => conversations.chatCatalog(agent),
    accounting: smallModels,
    account: async (agent) => {
      const launch = await accounts?.launch(agent)
      return launch ? { ...launch, identity: accounts?.list().accounts.find((entry) => entry.agent === agent && entry.id === launch.id)?.email ?? null } : null
    },
    observe: (facts) => analytics?.quick(facts)
  })
  const translations = new TranslationService(quick)
  conversations.setTitleGenerator(async (conversation, prompt) => {
    requireNativeModel(conversation.modelProvider)
    return (await quick.ask(conversation.agent, prompt, chatSettings.current().titleModels[conversation.agent], {
      kind: 'title', conversationId: conversation.id, baseline: () => conversations.costBaseline(conversation.id)
    })).text
  })
  const cliInstaller = new AgentCliInstaller(environment, terminals)
  const ports = new PortService(sessions, () => ({ terminals: terminals.list(), conversations: conversations.listAll() }))
  // An agent's own terminals: run in the conversation's folder unless it names another, and
  // asked about in the chat where the agent asks nothing for Conclave's MCP tools.
  const agentTerminals = new AgentTerminals(
    (id) => {
      const conversation = conversations.get(id)
      return { agent: conversation.agent, cwd: conversation.workspacePath }
    },
    (id, cwd, command) => terminals.run(id, cwd, command),
    (id, command, cwd) => conversations.askTerminal(id, command, cwd)
  )
  // A page of chat items as clients see them: a usage limit with what core means to do about it.
  const page = (result: { items: ChatItem[]; before: string | null }) => ({ ...result, items: limits.decorate(smallModels?.decorate(result.items) ?? result.items) })
  // The user going on with a conversation themselves: core no longer continues it after a limit.
  const userActed = async <T>(id: string, act: () => Promise<T>): Promise<T> => {
    conversations.attend(id)
    const since = limits.mark()
    const result = await act()
    limits.cancelFor(id, since)
    return result
  }
  const skillsLibrary = () => {
    if (!skills) throw new Rejection('skills-unavailable')
    return skills
  }
  const mcpServerStore = () => {
    if (!mcpServers) throw new Rejection('mcp-unavailable')
    return mcpServers
  }
  const accountStore = () => {
    if (!accounts) throw new Rejection('accounts-unavailable')
    return accounts
  }
  const imports = () => {
    if (!sessionImports) throw new Rejection('session-import-unavailable')
    return sessionImports
  }
  const pluginService = () => {
    if (!plugins) throw new Rejection('plugins-unavailable', '当前 core 不支持插件')
    return plugins
  }
  const target = (scope: NodeScope, connection: Connection) => {
    if (scope.nodeId && scope.nodeId !== 'local' && !federation) throw new Rejection('node-federation-unavailable')
    const node = federation?.target(scope, connection)
    if (node) registry().spaces.requireSpace(scope.spaceId ?? DEFAULT_SPACE_ID)
    return node
  }
  const usageTarget = (scope: NodeScope, connection: Connection) => {
    try {
      return federation?.target(scope, connection)
    } catch (error) {
      if (error instanceof Rejection && error.reason === 'node-not-in-space') throw new Rejection('node-space-forbidden')
      throw error
    }
  }
  const convRoute = (id: string, connection: Connection) =>
    connection.federated ? undefined : federation?.routes.get('conversation', id)
  const forwardImages = (remote: CoreNodeFederation, route: FederatedRoute, images: string[] | undefined) =>
    images?.length ? forwardAttachments(attachments.store, images, {
      begin: (size) => remote.onRoute(route, 'attachments.begin', { size }),
      append: (chunk) => remote.onRoute(route, 'attachments.append', chunk),
      commit: (uploadId) => remote.onRoute(route, 'attachments.commit', { uploadId })
    }) : images
  const termRoute = (id: string, connection: Connection) =>
    connection.federated ? undefined : federation?.routes.get('terminal', id)
  const routed = <M extends RpcMethod>(method: M, input: { id: string }, connection: Connection,
    local: () => RpcResult<M> | Promise<RpcResult<M>>) => {
    const route = convRoute(input.id, connection)
    return route && federation ? federation.onRoute(route, method, { ...input, id: route.remoteId }) : local()
  }
  const routedGit = <M extends GitMethod>(method: M, input: RpcParsedParams<M>, connection: Connection,
    local: () => RpcResult<M> | Promise<RpcResult<M>>) =>
    input.kind === 'conversation' ? routed(method, input, connection, local) : local()
  const routedNode = <M extends RpcMethod>(method: M, { nodeId, spaceId, ...payload }: RpcParsedParams<M> & NodeScope,
    connection: Connection, local: () => RpcResult<M> | Promise<RpcResult<M>>) => {
    const node = target({ nodeId, spaceId }, connection)
    return node && federation ? federation.onNode(node, method, payload) : local()
  }
  const routedFile = <M extends FileMethod>(method: M, input: RpcParsedParams<M>, connection: Connection,
    local: (scope: FileScope) => Promise<RpcResult<M>>) => {
    const { conversationId, roots } = input
    const route = conversationId && convRoute(conversationId, connection)
    if (route && federation) {
      const { nodeId, spaceId, ...payload } = input
      return federation.onRoute(route, method, { ...payload, conversationId: route.remoteId })
    }
    return routedNode(method, input, connection, () => local(fileScope(conversationId, roots)))
  }
  const updateRemote = async <M extends ConversationMutation>(method: M, input: RpcParsedParams<M> & { id: string }, connection: Connection,
    local: () => Promise<Conversation>) => {
    const route = convRoute(input.id, connection)
    if (!route || !federation) return local()
    const fresh = await federation.onRoute(route, method, { ...input, id: route.remoteId })
    return federation.saveConversation(route.nodeId, route.spaceId, fresh)
  }
  const inspect = async ({ id }: RpcParsedParams<'nodes.inspect'>) => {
    const node = registry().nodes.get(id)
    if (isCoreNode(node)) {
      if (!federation) throw new Rejection('node-federation-unavailable')
      return federation.inspect(node)
    }
    const result = await registry().nodes.testConnection(id)
    registry().changed('node', id)
    return result
  }
  const optionalFeatures: Partial<Record<(typeof CORE_FEATURES)[number], boolean>> = {
    'conversation-worktrees': conversations.supportsWorktrees,
    'node-connection-test': Boolean(topology),
    'session-retention': Boolean(sessionImports),
    'core-node-federation': Boolean(federation),
    'node-agent-cli-maintenance': Boolean(federation),
    'core-node-endpoints': Boolean(federation),
    'remote-node-workspace': Boolean(federation),
    'remote-file-preview': Boolean(federation),
    plugins: Boolean(plugins),
    'plugin-recommendations': Boolean(plugins),
    'git-plugins': Boolean(plugins),
    'skills-library': Boolean(skills),
    'skills-search': Boolean(skills),
    'skills-activation': Boolean(skills),
    'mcp-servers': Boolean(mcpServers),
    'small-model-stats': Boolean(smallModels),
    'agent-accounts': Boolean(accounts),
    'acp-registry': Boolean(acpRegistry)
  }
  const worktreeRequirements = (worktree?: boolean) => worktree ? [{
    feature: 'conversation-worktrees',
    rejection: new Rejection('worktree-unavailable', 'This node does not support worktree isolation. Upgrade the remote Core, choose another node, or turn off isolation.')
  }] : []
  const lineCreations = new Map<string, Promise<LineEntryResult>>()
  const createLine: RpcHandlers['lines.create'] = async ({ nodeId, spaceId, ...input }, connection) => {
    const node = target({ nodeId, spaceId }, connection)
    const externalId = input.origin?.externalId
    const create = async (): Promise<LineEntryResult> => {
      if (externalId && !connection.federated) {
        const existing = [...conversations.listAll(), ...(federation?.conversations({}) ?? [])]
          .find(conversation => conversation.archivedAt == null && conversation.origin?.externalId === externalId)
        if (existing) return { conversation: existing, deduplicated: true }
      }
      if (!node || !federation) {
        const agent = input.agent ?? topology?.spaces.space(spaceId ?? DEFAULT_SPACE_ID).defaultAgent ?? undefined
        return createLineEntry({ ...input, spaceId, agent }, conversations)
      }
      return federation.withConversationRoutes(node.id, async () => {
        const required = worktreeRequirements(input.worktree)
        if ([input.model, input.effort, input.worktree, input.branch, input.referencePaths, input.peerCliEnabled].some(value => value !== undefined)) {
          required.push({ feature: 'line-bridge-options', rejection: new Rejection('line-bridge-options-unavailable', 'Upgrade the remote Core to use these Line options.') })
        }
        const result = await federation.onNode(node, 'lines.create', input, required)
        return { ...result, conversation: federation.saveConversation(node.id, spaceId, result.conversation) }
      })
    }
    if (!externalId) return create()
    const previous = lineCreations.get(externalId)
    if (previous) return { conversation: (await previous).conversation, deduplicated: true }
    const pending = create()
    lineCreations.set(externalId, pending)
    try { return await pending } finally { lineCreations.delete(externalId) }
  }
  const lineIndex: RpcHandlers['lines.index'] = (input, connection) => routed('lines.index', input, connection, async () => {
    const context = await conversationLineContext(conversations, input.id)
    const snapshot = await syncLineIndex(context.conversation, context.messages, context.location.branch, context)
    const fill = conversations.stageFacts(input.id)?.context
    return { ...snapshot, usage: {
      ...turns.conversationUsage(input.id), contextUsedTokens: fill?.used ?? null, contextWindowTokens: fill?.window ?? null
    } }
  })
  return {
    ...retiredRpcHandlers,
    'nodes.list': ({ spaceId }) =>
      registry().nodes.list().filter(node => !spaceId || node.allowedSpaces === null || node.allowedSpaces.includes(spaceId))
        .map(node => federation?.describe(node) ?? node),
    'nodes.get': ({ id }) => {
      const node = registry().nodes.get(id)
      return federation?.describe(node) ?? node
    },
    'nodes.testConnection': inspect,
    'nodes.inspect': async (params) => {
      const node = await inspect(params)
      if (node.transport.kind !== 'local') return node
      const [runtime, checked] = await Promise.all([
        checkNodeHealth(sessions), environment.check(false).catch(() => null)
      ])
      return { ...node, core: {
        ...runtime, serverVersion: packageJson.version, protocolVersion: PROTOCOL_VERSION,
        compatible: true, environment: checked
      } }
    },
    'nodes.save': ({ token, keepCredential, ...node }) => {
      if (federation) return federation.save(node, token, Boolean(keepCredential))
      const saved = registry().nodes.save(node)
      registry().changed('node', saved.id)
      return saved
    },
    'nodes.delete': ({ id }) => {
      if (federation) return federation.remove(id)
      registry().nodes.delete(id)
      registry().changed('node', id)
      return OK
    },
    'workbenchesV2.list': () => registry().spaces.spaces(),
    'workbenchesV2.save': input => {
      const saved = registry().spaces.save(input)
      registry().changed('space', saved.id)
      return saved
    },
    'workbenchesV2.delete': ({ id }) => {
      if (terminalOpens.has(id)) throw new Rejection('space-in-use')
      registry().spaces.delete(id)
      registry().changed('space', id)
      return OK
    },
    'plugins.recommended': () => pluginService().recommended(),
    'plugins.installRecommended': ({ id }) => pluginService().installRecommended(id),
    'plugins.list': () => pluginService().list(),
    'plugins.install': ({ source }) => pluginService().install(source),
    'plugins.update': ({ id }) => pluginService().update(id),
    'plugins.reload': ({ id }) => pluginService().reload(id),
    'plugins.setEnabled': ({ id, enabled }) => pluginService().setEnabled(id, enabled),
    'plugins.rollback': ({ id, version }) => pluginService().rollback(id, version),
    'plugins.uninstall': async ({ id }) => { await pluginService().uninstall(id); return OK },
    'git.status': (input, connection) => routedGit('git.status', input, connection, () => git.status(input)),
    'git.favorite': async (input, connection) => {
      const remote = input.kind === 'conversation' && Boolean(convRoute(input.id, connection))
      const result = await routedGit('git.favorite', input, connection, async () => {
        await git.favorite(input, input.ref, input.favorite)
        return OK
      })
      if (remote) gitChanged()
      return result
    },
    'git.history': (input, connection) => routedGit('git.history', input, connection, () => git.history(input, input.ref, input.offset, input.query, input.tips)),
    'git.detail': (input, connection) => routedGit('git.detail', input, connection, () => git.detail(input, input.sha, input.parent)),
    'git.containing': (input, connection) => routedGit('git.containing', input, connection, () => git.containing(input, input.sha)),
    'git.diff': (input, connection) => routedGit('git.diff', input, connection, () => git.diff(input, input.base, input.sha, input.file)),
    'git.compare': (input, connection) => routedGit('git.compare', input, connection, () => git.compare(input, input.ref, input.direct)),
    'git.execute': async ({ deliveryMatterId, ...input }, connection) => {
      const remote = input.kind === 'conversation' && Boolean(convRoute(input.id, connection))
      if (deliveryMatterId) throw new Rejection('delivery-ledger-retired')
      const result = await routedGit('git.execute', input, connection, () => git.execute(input, input.action))
      if (remote) gitChanged()
      return result
    },
    'git.outgoing': (input, connection) => routedGit('git.outgoing', input, connection, () => git.outgoing(input, input.remote, input.name)),
    'git.commitMessage': (input, connection) => routedGit('git.commitMessage', input, connection, async () => {
      if (input.kind === 'conversation') requireNativeModel(conversations.get(input.id).modelProvider)
      const { agent, dir } = await git.writer(input)
      const context = await commitContext(dir)
      const conversationId = input.kind === 'conversation' ? input.id : null
      const answer = await quick.ask(agent, commitMessagePrompt(context), input.model, {
        kind: 'commitMessage', conversationId,
        baseline: () => conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE
      })
      return { message: cleanCommitMessage(answer.text), model: answer.model }
    }),
    'system.hello': async () => {
      const daemonFeatures = await sessions.features?.()
      const native: Partial<Record<(typeof CORE_FEATURES)[number], boolean>> = {
        'rust-daemon': daemonFeatures?.includes('rust-daemon') ?? false,
        'native-io': Boolean(resolveNativeBinary('conclave-io'))
      }
      const features = CORE_FEATURES.filter(feature => (native[feature] ?? optionalFeatures[feature]) !== false)
      const build = buildInfo()
      return {
        protocolVersion: PROTOCOL_VERSION, serverVersion: packageJson.version, features,
        ...(build.commit ? { commit: build.commit } : {}),
        ...(build.builtAt ? { builtAt: build.builtAt } : {})
      }
    },
    'lines.create': createLine,
    'lines.index': lineIndex,
    'lines.exits': ({ id }, connection) => id
      ? routed('lines.exits', { id }, connection, () => loadExitActions(home)) : loadExitActions(home),
    'lines.runExit': (input, connection) => routed('lines.runExit', input, connection, async () => {
      const action = (await loadExitActions(home)).find(candidate => candidate.id === input.actionId)
      if (!action) throw new Rejection('line-exit-not-found')
      const context = await conversationLineContext(conversations, input.id)
      return runLineExit(action, context.conversation, context.messages, context)
    }),
    'files.resolve': (input, connection) => routedFile('files.resolve', input, connection, scope => files.resolve(scope, input.path)),
    'files.read': (input, connection) => routedFile('files.read', input, connection, scope => files.read(scope, input.path)),
    'files.list': (input, connection) => routedFile('files.list', input, connection, scope => files.list(scope, input.path)),
    'files.write': (input, connection) => routedFile('files.write', input, connection, scope => files.write(scope, input.path, input.text, input.expectedMtimeMs)),
    'system.awakeStatus': () => awake.status(),
    'system.setAwakeMode': ({ mode }) => awake.setMode(mode),
    'system.chatSettings': () => chatSettings.current(),
    'system.setChatSettings': (patch) => chatSettings.update(patch),
    'skills.list': () => [...skillsLibrary().list()],
    'skills.recommended': () => [...skillsLibrary().recommended()],
    'skills.search': ({ query }) => { skillsLibrary(); return searchSkills(query) },
    'skills.install': ({ url }) => skillsLibrary().install(url),
    'skills.setActivation': ({ id, activation }) => skillsLibrary().setActivation(id, activation),
    'skills.readme': async ({ id }) => ({ text: await skillsLibrary().readme(id) }),
    'skills.checkUpdate': ({ id }) => skillsLibrary().checkUpdate(id),
    'skills.update': ({ id, commit, allowUnavailable }) => skillsLibrary().update(id, commit, allowUnavailable),
    'skills.rollback': ({ id }) => skillsLibrary().rollback(id),
    'skills.remove': async ({ id }) => { await skillsLibrary().remove(id); return OK },
    'mcpServers.list': () => [...mcpServerStore().list()],
    'mcpServers.save': (input) => mcpServerStore().save(input),
    'mcpServers.setEnabled': ({ name, enabled }) => mcpServerStore().setEnabled(name, enabled),
    'mcpServers.remove': async ({ name }) => { await mcpServerStore().remove(name); return OK },
    'mcpServers.probe': ({ name }) => mcpServerStore().probe(name),
    'mcpServers.importable': () => mcpServerStore().importable(),
    'mcpServers.import': ({ items, agents }) => mcpServerStore().import(items, agents),
    'sessionImports.prunePreview': ({ retentionDays }) => imports().previewRetention(retentionDays),
    'sessionImports.prune': ({ retentionDays, fingerprint }) => imports().pruneRetention(retentionDays, fingerprint),
    'sessionImports.list': async (scope, connection) => {
      const node = target(scope, connection)
      if (!node || !federation) {
        const sessions = await imports().list()
        return { sessions: scope.spaceId
          ? sessions.filter(session => !session.conversationId || spaceIdOf(conversations.get(session.conversationId)) === scope.spaceId)
          : sessions }
      }
      const { sessions } = await federation.onNode(node, 'sessionImports.list', {})
      const spaceId = scope.spaceId ?? DEFAULT_SPACE_ID
      return { sessions: sessions.flatMap(session => {
        const route = session.conversationId && federation.routes.remote('conversation', node.id, session.conversationId)
        if (route && route.spaceId !== spaceId) return []
        return [{ ...session, conversationId: route ? route.id : null, status: route ? session.status : 'new' }]
      }) }
    },
    'sessionImports.import': async ({ nodeId, spaceId, sessions }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return { conversations: await imports().import(sessions, spaceId) }
      return federation.withConversationRoutes(node.id, async () => {
        const result = await federation.onNode(node, 'sessionImports.import', { sessions })
        return { conversations: result.conversations.map(conversation => federation.saveConversation(node.id, spaceId, conversation)) }
      })
    },
    'sessionImports.delete': async ({ nodeId, spaceId, agent, sessionId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) {
        const status = await imports().deleteSessionSource(agent, sessionId)
        return { ok: true, status }
      }
      return federation.onNode(node, 'sessionImports.delete', { agent, sessionId })
    },
    'sessionImports.sync': async ({ conversationId, nodeId, spaceId }, connection) => {
      const route = convRoute(conversationId, connection)
      if (route && federation) {
        if ((nodeId && nodeId !== route.nodeId) || (spaceId && spaceId !== route.spaceId)) throw new Rejection('node-space-mismatch')
        return federation.onRoute(route, 'sessionImports.sync', { conversationId: route.remoteId })
      }
      if (target({ nodeId, spaceId }, connection)) throw new Rejection('conversation-not-found')
      return { synced: await imports().sync(conversationId) }
    },
    'accounts.list': () => accountStore().list(),
    'accounts.add': ({ agent, label }) => accountStore().add(agent, label),
    'accounts.login': ({ agent, id }) => accountStore().login(agent, id),
    'accounts.rename': ({ agent, id, label }) => accountStore().rename(agent, id, label),
    'accounts.remove': async ({ agent, id }) => { await accountStore().remove(agent, id); return OK },
    'accounts.activate': ({ agent, id }) => accountStore().activate(agent, id),
    'accounts.setAutoSwitch': ({ autoSwitch }) => accountStore().setAutoSwitch(autoSwitch),
    'debug.wire': ({ id, stageId, before }) => {
      const known = new Map(conversations.stages(id).map((stage) => [stage.id, stage]))
      const stages = wire.stages(id)
        .map((found) => {
          const stage = known.get(found.stageId)
          return {
            stageId: found.stageId,
            agent: stage?.agent ?? null,
            startedAt: stage?.startedAt ?? found.createdAt,
            endedAt: stage ? stage.endedAt : null,
            bytes: found.bytes,
            file: wire.file(id, found.stageId)
          }
        })
        .sort((a, b) => b.startedAt - a.startedAt)
      const shown = stages.find((stage) => stage.stageId === stageId) ?? stages[0]
      if (!shown) return { stages, stageId: null, entries: [], before: null }
      return { stages, stageId: shown.stageId, ...wire.page(id, shown.stageId, before) }
    },
    'debug.watchWire': ({ id }, connection) => {
      conversations.get(id)
      connection.wiring.add(id)
      return OK
    },
    'debug.unwatchWire': ({ id }, connection) => { connection.wiring.delete(id); return OK },
    'debug.wireUsage': () => wire.usage(),
    'debug.clearWire': () => wire.clear(),
    'system.agentCliStatus': async ({ agent, refresh, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return maintenance().list(agent, refresh)
      const statuses = await federation.onNode(node, 'system.agentCliStatus', { agent, refresh })
      return statuses.map(status => federation.routeCliStatus(node.id, status, spaceId ?? DEFAULT_SPACE_ID))
    },
    'system.upgradeAgentCli': async ({ agent, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return maintenance().upgrade(agent)
      const result = await federation.onNode(node, 'system.upgradeAgentCli', { agent })
      const terminal = result.terminal && federation.saveTerminal(node.id, spaceId, result.terminal)
      const status = terminal ? { ...result.status, terminalId: terminal.id } : federation.routeCliStatus(node.id, result.status, spaceId ?? DEFAULT_SPACE_ID)
      return { status, terminal }
    },
    'system.upgradeAllAgentClis': ({ agents, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      return node && federation ? federation.upgradeAllAgentClis(node, spaceId ?? DEFAULT_SPACE_ID, agents) : maintenance().upgradeAll(agents)
    },
    'system.cancelAgentCliUpgrade': async ({ agent, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return maintenance().cancel(agent)
      return federation.routeCliStatus(node.id, await federation.onNode(node, 'system.cancelAgentCliUpgrade', { agent }), spaceId ?? DEFAULT_SPACE_ID)
    },
    'system.nodeHealth': () => checkNodeHealth(sessions),
    'system.environment': (input, connection) => routedNode('system.environment', input, connection, () => environment.check(input.refresh ?? false)),
    'agent.smokeTest': ({ agent }) => runAgentSmokeTest(agent, environment),
    'system.installAgentCli': async ({ agent, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      return node && federation
        ? federation.saveTerminal(node.id, spaceId, await federation.onNode(node, 'system.installAgentCli', { agent }))
        : cliInstaller.install(agent)
    },
    'acpRegistry.search': ({ query, refresh }) => acpRegistryService().search({ query, refresh }),
    'acpRegistry.list': () => acpRegistryService().list(),
    'acpRegistry.install': ({ id }) => acpRegistryService().install(id),
    'acpRegistry.update': ({ id }) => acpRegistryService().update(id),
    'acpRegistry.uninstall': async ({ id }) => { await acpRegistryService().uninstall(id); return OK },
    'system.pickFolder': async ({ defaultPath, title }) => {
      const pathModule = await import('node:path')
      const targetPath = defaultPath ? pathModule.resolve(defaultPath) : (process.env.HOME || process.cwd() || '/')
      if (process.platform === 'linux') {
        try {
          const { execFile } = await import('node:child_process')
          const { promisify } = await import('node:util')
          const execFileAsync = promisify(execFile)
          const args = ['--file-selection', '--directory', `--title=${title || '选择项目目录'}`]
          if (targetPath) args.push(`--filename=${targetPath.endsWith('/') ? targetPath : targetPath + '/'}`)
          const { stdout } = await execFileAsync('zenity', args, { env: process.env, timeout: 60_000 })
          const picked = stdout.trim()
          return { path: picked || null }
        } catch {
          return { path: null }
        }
      } else if (process.platform === 'darwin') {
        try {
          const { execFile } = await import('node:child_process')
          const { promisify } = await import('node:util')
          const execFileAsync = promisify(execFile)
          const prompt = title ? title.replace(/"/g, '\\"') : '选择项目目录'
          const script = `POSIX path of (choose folder with prompt "${prompt}")`
          const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 60_000 })
          const picked = stdout.trim()
          return { path: picked || null }
        } catch {
          return { path: null }
        }
      }
      return { path: null }
    },
    'fs.listDirectories': (input, connection) => routedNode('fs.listDirectories', input, connection, async () => {
      const dirPath = input.path
      const { readdir, stat, realpath } = await import('node:fs/promises')
      const os = await import('node:os')
      const pathModule = await import('node:path')
      const target = dirPath ? pathModule.resolve(dirPath) : (process.env.HOME || os.homedir())
      const realTarget = await realpath(target).catch(() => target)
      let entries: string[] = []
      try {
        entries = await readdir(realTarget)
      } catch {
        return {
          current: realTarget,
          parent: pathModule.dirname(realTarget) !== realTarget ? pathModule.dirname(realTarget) : null,
          directories: []
        }
      }
      const directories: Array<{ name: string; path: string; isGit: boolean }> = []
      for (const entry of entries) {
        if (entry.startsWith('.') && entry !== '.conclave' && entry !== '.conclave') continue
        const subPath = pathModule.join(realTarget, entry)
        try {
          const s = await stat(subPath)
          if (s.isDirectory()) {
            const hasGit = await stat(pathModule.join(subPath, '.git')).then(() => true, () => false)
            directories.push({ name: entry, path: subPath, isGit: hasGit })
          }
        } catch {}
      }
      directories.sort((a, b) => a.name.localeCompare(b.name))
      const parent = pathModule.dirname(realTarget) !== realTarget ? pathModule.dirname(realTarget) : null
      return { current: realTarget, parent, directories }
    }),
    'fs.createDirectory': (input, connection) => routedNode('fs.createDirectory', input, connection, async () => {
      const { mkdir } = await import('node:fs/promises')
      const { resolve } = await import('node:path')
      const path = resolve(input.path)
      const created = await mkdir(path, { recursive: true })
      return { path, created: created !== undefined }
    }),
    'fs.validatePath': (input, connection) => routedNode('fs.validatePath', input, connection, async () => {
      const { stat, realpath } = await import('node:fs/promises')
      const pathModule = await import('node:path')
      try {
        const resolved = await realpath(pathModule.resolve(input.path))
        const s = await stat(resolved)
        const isDir = s.isDirectory()
        const isGit = isDir ? await stat(pathModule.join(resolved, '.git')).then(() => true, () => false) : false
        return { valid: true, exists: true, isDirectory: isDir, isGit }
      } catch {
        return { valid: false, exists: false, isDirectory: false, isGit: false }
      }
    }),
    'conversations.list': ({ includeTasks, includeSquads, includeDelegates, nodeId, spaceId }, connection) => {
      if (nodeId && nodeId !== 'local') target({ nodeId, spaceId }, connection)
      const native = !nodeId || nodeId === 'local' ? conversations.list(includeTasks, includeSquads, includeDelegates)
        .filter(conversation => !spaceId || spaceIdOf(conversation) === spaceId) : []
      const remote = nodeId === 'local' || connection.federated ? [] : federation?.conversations({ nodeId, spaceId }) ?? []
      return [...native, ...remote].sort((a, b) => b.updatedAt - a.updatedAt)
    },
    'conversations.get': ({ id }, connection) => {
      const route = convRoute(id, connection)
      return route && federation ? federation.routes.conversation(route, federation.isOffline(route)) : conversations.get(id)
    },
    'conversations.configuration': (input, connection) => routed('conversations.configuration', input, connection, () => conversations.configuration(input.id)),
    'conversations.helper': ({ id }, connection) => convRoute(id, connection) ? null : conversations.helper(id),
    'conversations.create': async ({ agent, projectPaths, allowBypass, nodeId, spaceId, toolkit, toolSelection, modelProvider, ...start }, connection) => {
      requireNativeModel(modelProvider)
      if (toolkit) throw new Rejection('workspace-toolkits-retired')
      const options = { ...start, toolSelection: connection.federated ? toolSelection : undefined }
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return conversations.create(agent, projectPaths, allowBypass, { ...options, permissionMode: startPermission(agent, start.permissionMode, start.clientBypass), spaceId })
      if (options.helperOf) throw new Rejection('node-remote-helper-unsupported')
      return federation.withConversationRoutes(node.id, async () => {
        const required = worktreeRequirements(options.worktree)
        const remote = await federation.onNode(node, 'conversations.create', { agent, projectPaths, allowBypass, ...options, modelProvider: null }, required).catch((error: unknown) => {
          if (options.worktree && error instanceof Rejection) {
            if (error.reason === 'worktree-not-git') throw new Rejection(error.reason, 'Choose a Git checkout on the remote node or turn off worktree isolation.')
            if (error.reason === 'worktree-failed') throw new Rejection(error.reason, 'Check the remote repository and worktree directory, or choose another project and retry.')
          }
          throw error
        })
        return federation.saveConversation(node.id, spaceId, remote)
      })
    },
    'conversations.chatCatalog': ({ agent, modelProvider, nodeId, spaceId, refresh }, connection) => {
      requireNativeModel(modelProvider)
      const node = target({ nodeId, spaceId }, connection)
      return node && federation
        ? federation.onNode(node, 'conversations.chatCatalog', { agent, ...(refresh ? { refresh: true } : {}) })
        : conversations.chatCatalog(agent, { refresh })
    },
    'conversations.translate': (input, connection) => routed('conversations.translate', input, connection, () => {
      const { id, text, to, model } = input
      const current = conversations.get(id)
      requireNativeModel(current.modelProvider)
      return translations.translate(current.agent, text, to, model, { kind: 'translation', conversationId: id, baseline: () => conversations.costBaseline(id) })
    }),
    'conversations.setAdditionalProjects': (input, connection) => updateRemote('conversations.setAdditionalProjects', input, connection, async () => conversations.setAdditionalProjects(input.id, input.projectPaths)),
    'conversations.rename': (input, connection) => updateRemote('conversations.rename', input, connection, async () => conversations.rename(input.id, input.title)),
    'conversations.setPinned': (input, connection) => updateRemote('conversations.setPinned', input, connection, async () => conversations.setPinned(input.id, input.pinned)),
    'conversations.setArchived': (input, connection) => updateRemote('conversations.setArchived', input, connection, async () => conversations.setArchived(input.id, input.archived)),
    'conversations.setPeerCli': (input, connection) => updateRemote('conversations.setPeerCli', input, connection, async () => conversations.setPeerCli(input.id, input.enabled, input.targets)),
    'conversations.continue': (input, connection) => updateRemote('conversations.continue', input, connection, () => userActed(input.id, () => conversations.continue(input.id, input.allowBypass))),
    'conversations.handoff': async (input, connection) => {
      const { id, agent, note, stopRunning, allowBypass, clientBypass, permissionMode, model, effort, references, nodeId, modelProvider, projectPaths } = input
      requireNativeModel(modelProvider)
      const route = convRoute(id, connection)
      const current = route && federation ? federation.routes.conversation(route, federation.isOffline(route)) : conversations.get(id)
      const destination = nodeId ?? route?.nodeId ?? 'local'
      const spaceId = spaceIdOf(current)
      const sameNode = destination === (route?.nodeId ?? 'local')
      if (sameNode && agent === current.agent && modelProvider !== null) requireNativeModel(current.modelProvider)
      // A routed Line stays historical; hand off into a new native conversation instead.
      if (sameNode && current.modelProvider == null && projectPaths === undefined) {
        return updateRemote('conversations.handoff', { id, agent, note, stopRunning, allowBypass, clientBypass, permissionMode, model, effort, references }, connection, () =>
          conversations.handoff(id, agent, note, stopRunning, allowBypass, { permissionMode: startPermission(agent, permissionMode, clientBypass), model, effort, references }))
      }
      const node = target({ nodeId: destination, spaceId }, connection)
      if (current.archivedAt != null) throw new Rejection('conversation-archived')
      if (!canReuseConversation(current) || current.workspaceReadOnly) throw new Rejection('read-only-workspace')
      if (current.starting || (current.chat && current.chat.turn !== 'idle')) {
        if (!stopRunning) throw new Rejection('conversation-running')
      }
      if (stopRunning && current.sessionId) await routed('conversations.stop', { id }, connection, () => conversations.stop(id))
      let text: string
      if (current.lineEntry) {
        const index = current.draftText === undefined ? await lineIndex({ id }, connection) : null
        text = [index?.indexPath, note || current.draftText].filter(Boolean).join('\n\n')
      } else {
        const transcript = (await routed('conversations.messages', { id }, connection, async () => conversations.messages(id)))
          .slice(-16).map(message => `${message.role}: ${message.text.slice(0, 2400)}`).join('\n\n')
        text = ['Continue this conversation using the context below.', current.title, note, transcript].filter(Boolean).join('\n\n')
      }
      const paths = projectPaths ?? (sameNode ? current.projectPaths : [])
      const options = { deferStart: true, permissionMode: permissionMode ?? undefined, model: model ?? undefined, effort: effort ?? undefined, lineEntry: current.lineEntry }
      const ref = randomUUID()
      const message = { ref, text, ...(sameNode ? { references: chatReferencesFor(note, text, references) } : {}) }
      if (node && federation) {
        const created = await federation.withConversationRoutes(node.id, async () => {
          const remote = await federation.onNode(node, 'conversations.create', { agent, projectPaths: paths, allowBypass, clientBypass, ...options, modelProvider: null })
          federation.saveConversation(node.id, spaceId, remote)
          return remote
        })
        const started = await federation.onNode(node, 'conversations.submit', { id: created.id, ...message })
        return federation.saveConversation(node.id, spaceId, started)
      }
      const created = await conversations.create(agent, paths, allowBypass, { ...options, permissionMode: startPermission(agent, permissionMode, clientBypass), spaceId })
      return conversations.submit(created.id, message)
    },
    'conversations.fork': async (input, connection) => {
      const { id, stageId, itemId, agent, context } = input
      const route = convRoute(id, connection)
      if (!route || !federation) return conversations.fork(id, stageId, itemId, { agent, context })
      return federation.withConversationRoutes(route.nodeId, async () => {
        const remote = await federation.onRoute(route, 'conversations.fork', { ...input, id: route.remoteId })
        return federation.saveConversation(route.nodeId, route.spaceId, remote)
      })
    },
    'conversations.setOption': (input, connection) => routed('conversations.setOption', input, connection, async () => {
      const value = input.option === 'permissionMode' && input.value === 'bypass' && !input.clientBypass
        ? upgradeLegacyPermissionMode(conversations.get(input.id).agent, input.value) : input.value
      await conversations.setOption(input.id, input.option, value)
      return OK
    }),
    'conversations.send': async (input, connection) => {
      const { id, text, images, queue, steer, ref, references } = input
      const route = convRoute(id, connection)
      if (route && federation) {
        requireNativeModel(federation.routes.conversation(route, false).modelProvider)
        const mapped = await forwardImages(federation, route, images)
        return federation.onRoute(route, 'conversations.send', { ...input, id: route.remoteId, images: mapped })
      }
      return userActed(id, async () => {
        await conversations.send(id, text, images, queue, steer, ref, references)
        return OK
      })
    },
    'conversations.submit': async (input, connection) => {
      const { id, ...message } = input
      const route = convRoute(id, connection)
      if (!route || !federation) return userActed(id, () => conversations.submit(id, message))
      requireNativeModel(federation.routes.conversation(route, false).modelProvider)
      const images = await forwardImages(federation, route, message.images)
      const fresh = await federation.onRoute(route, 'conversations.submit', { ...message, id: route.remoteId, images })
      return federation.saveConversation(route.nodeId, route.spaceId, fresh)
    },
    'conversations.cancelQueued': (input, connection) => routed('conversations.cancelQueued', input, connection, () => { conversations.cancelQueued(input.id, input.ref); return OK }),
    'conversations.sendQueued': (input, connection) => routed('conversations.sendQueued', input, connection, () => userActed(input.id, async () => { await conversations.sendQueued(input.id, input.ref, input.now); return OK })),
    'conversations.setUsageLimitAutoContinue': (input, connection) => routed('conversations.setUsageLimitAutoContinue', input, connection, () => {
      limits.setAutoContinue(input.id, input.stageId, input.itemId, input.autoContinue)
      return OK
    }),
    'conversations.retryUsageLimit': (input, connection) => routed('conversations.retryUsageLimit', input, connection, async () => { await limits.retry(input.id, input.stageId, input.itemId); return OK }),
    'conversations.retryTurn': (input, connection) => routed('conversations.retryTurn', input, connection, async () => { await conversations.retryTurn(input.id, input.stageId, input.itemId); return OK }),
    'conversations.interrupt': (input, connection) => routed('conversations.interrupt', input, connection, async () => { await conversations.interrupt(input.id); return OK }),
    'conversations.stopBackground': (input, connection) => routed('conversations.stopBackground', input, connection, async () => { await conversations.stopBackground(input.id, input.itemId); return OK }),
    'conversations.respond': (input, connection) => routed('conversations.respond', input, connection, async () => {
      const { id, requestId, ...answer } = input
      conversations.attend(id)
      await conversations.respond(id, requestId, answer)
      return OK
    }),
    // Read after subscribing, so an item that changes in between reaches the client either way.
    'conversations.watchChat': ({ id }, connection) => {
      const route = convRoute(id, connection)
      if (route && federation) return federation.watch(route, connection)
      connection.watching.add(id)
      void sessionImports?.sync(id).catch(() => {})
      return page(conversations.chatPage(id))
    },
    'conversations.unwatchChat': ({ id }, connection) => {
      const route = convRoute(id, connection)
      if (route && federation) federation.unwatch(route, connection)
      else connection.watching.delete(id)
      return OK
    },
    'conversations.chatItems': (input, connection) => {
      const route = convRoute(input.id, connection)
      if (route && federation?.isOffline(route)) return { items: [], before: null }
      return routed('conversations.chatItems', input, connection, () => page(conversations.chatPage(input.id, input.before)))
    },
    // Any idle time will do: Infinity is past every agent's last activity.
    'conversations.releaseIdle': async () => ({ released: await conversations.releaseIdle(Infinity) }),
    'conversations.stop': (input, connection) => updateRemote('conversations.stop', input, connection, () => userActed(input.id, () => conversations.stop(input.id))),
    'conversations.delete': async ({ id }, connection) => {
      const route = convRoute(id, connection)
      if (route && federation) {
        await federation.onRoute(route, 'conversations.delete', { id: route.remoteId })
        if (federation.routes.get('conversation', id)) federation.forget(route)
        // The Line's own core takes its own children; the ones it spawned on other cores are here.
        await federation.deletePeered([id, route.remoteId])
      } else {
        const tree = conversations.deletionTree(id)
        await conversations.delete(id)
        await federation?.deletePeered(tree)
      }
      return OK
    },
    'conversations.messages': async (input, connection) => (await routed('conversations.messages', input, connection, () => conversations.messages(input.id)))
      .map(message => ({ ...message, conversationId: input.id })),
    'conversations.contextReceipt': async (input, connection) => {
      const receipt = await routed('conversations.contextReceipt', input, connection, () => conversations.contextReceipt(input.id, input.stageId))
      return receipt && { ...receipt, conversationId: input.id }
    },
    'conversations.stages': async (input, connection) => (await routed('conversations.stages', input, connection, () => conversations.stages(input.id)))
      .map(stage => ({ ...stage, conversationId: input.id })),
    'conversations.branches': (input, connection) => routed('conversations.branches', input, connection, () => conversations.branches(input.id, input.includeRepository)),
    'conversations.branchOptions': (input, connection) => routed('conversations.branchOptions', input, connection, () => conversations.branchOptions(input.id)),
    'projects.branches': (input, connection) => routedNode('projects.branches', input, connection, () => conversations.projectBranchOptions(input.path)),
    'conversations.switchBranch': async ({ id, project, ref }) => { await git.execute({ kind: 'conversation', id, project }, { kind: 'switch', ref }); return conversations.get(id) },
    'conversations.createBranch': async ({ id, project, name }) => { await git.execute({ kind: 'conversation', id, project }, { kind: 'create', name, ref: 'HEAD', checkout: true }); return conversations.get(id) },
    'conversations.commitPush': async ({ id, project, message }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: true }); return { commit: result.commit ?? '', branch: result.branch ?? '', upstream: result.upstream ?? '' } },
    'conversations.commit': async ({ id, project, message }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'commit', message, push: false }); return { commit: result.commit ?? '', branch: result.branch ?? '' } },
    'conversations.push': async ({ id, project }) => { const result = await git.execute({ kind: 'conversation', id, project }, { kind: 'push' }); return { branch: result.branch ?? '', upstream: result.upstream ?? '' } },
    'conversations.search': ({ query }) => conversations.search(query),
    'conversations.changes': ({ id }) => conversations.changes(id),
    'conversations.diff': async ({ deliveryMatterId, ...input }, connection) => {
      if (deliveryMatterId) throw new Rejection('delivery-ledger-retired')
      return routed('conversations.diff', input, connection, () => conversations.diff(input.id, input.project, input.file))
    },
    'conversations.checkpoints': ({ id }) => conversations.checkpoints(id),
    'conversations.diffCheckpoint': ({ id, fromRef, toRef }) => conversations.diffCheckpoint(id, fromRef, toRef),
    'conversations.rollbackCheckpoint': ({ id, checkpointId }) => conversations.rollbackCheckpoint(id, checkpointId),
    'attachments.begin': ({ size }, connection) => ({ uploadId: attachments.uploads.begin(connection, size) }),
    'attachments.append': ({ uploadId, offset, data }, connection) => {
      attachments.uploads.append(connection, uploadId, offset, data)
      return OK
    },
    'attachments.commit': ({ uploadId }, connection) => attachments.uploads.commit(connection, uploadId),
    'attachments.stat': (input, connection) => routedNode('attachments.stat', input, connection, async () => {
      const info = await attachments.store.info(input.id)
      if (!info) throw new Rejection('attachment-not-found', `no image ${input.id}`)
      return info
    }),
    'attachments.read': (input, connection) => routedNode('attachments.read', input, connection, async () => ({
      data: Buffer.from(await attachments.store.read(input.id, input.offset, input.length)).toString('base64')
    })),
    'ports.list': () => ports.list(),
    'ports.stop': async (ref) => { await ports.stop(ref); return OK },
    'terminals.list': (scope, connection) => {
      if (scope.nodeId && scope.nodeId !== 'local') target(scope, connection)
      const local = !scope.nodeId || scope.nodeId === 'local'
        ? terminals.list().filter(terminal => !scope.spaceId || !terminal.spaceId || terminal.spaceId === scope.spaceId)
        : []
      return scope.nodeId === 'local' || connection.federated ? local : [...local, ...(federation?.terminals(scope) ?? [])]
    },
    'terminals.open': async ({ cwd, colorPrompt, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (spaceId) topology?.spaces.requireSpace(spaceId)
      const owner = spaceId ?? DEFAULT_SPACE_ID
      terminalOpens.set(owner, (terminalOpens.get(owner) ?? 0) + 1)
      try {
        if (!node || !federation) return await terminals.open(cwd, colorPrompt, owner)
        const terminal = await federation.onNode(node, 'terminals.open', { cwd, colorPrompt })
        return federation.saveTerminal(node.id, owner, terminal)
      } finally {
        const count = terminalOpens.get(owner) ?? 0
        if (count > 1) terminalOpens.set(owner, count - 1)
        else terminalOpens.delete(owner)
      }
    },
    'terminals.run': ({ conversationId, command, cwd }) => {
      if (conversations.get(conversationId).workspaceReadOnly) throw new Rejection('read-only-workspace')
      return agentTerminals.run(conversationId, command, cwd)
    },
    'terminals.read': ({ conversationId, id, tail }) => terminals.read(conversationId, id, tail),
    'terminals.stop': async ({ conversationId, id }) => {
      await terminals.stop(conversationId, id)
      return OK
    },
    'terminals.close': async ({ id }, connection) => {
      const route = termRoute(id, connection)
      if (route && federation) {
        await federation.onRoute(route, 'terminals.close', { id: route.remoteId })
        if (federation.routes.get('terminal', id)) federation.forget(route)
      } else await terminals.kill(id)
      return OK
    },
    'terminalCommands.list': () => terminalCommands.list(),
    'terminalCommands.save': (params) => terminalCommands.save(params),
    'terminalCommands.delete': ({ id }) => {
      terminalCommands.delete(id)
      return OK
    },
    'chatCommands.list': () => chatCommands.list(),
    'chatCommands.save': (params) => chatCommands.save(params),
    'chatCommands.delete': ({ id }) => {
      chatCommands.delete(id)
      return OK
    },
    'sessions.attach': async ({ sessionId, fromOffset }, connection) => {
      const route = termRoute(sessionId, connection)
      if (route && federation) return federation.attach(route, { sessionId, fromOffset }, connection)
      connection.attached.add(sessionId)
      try {
        const { buffer, bufferStart, endOffset, exited, io } = await sessions.request('attach', { sessionId })
        // An agent's output is JSON for core, not a terminal to draw; keystrokes would reach its stdin.
        if (io === 'pipe') throw new Rejection('chat-session', 'this session runs in chat mode')
        const start = Math.max(bufferStart, Math.min(fromOffset ?? bufferStart, endOffset))
        return { buffer: buffer.slice(start - bufferStart), bufferStart: start, endOffset, exited }
      } catch (error) {
        connection.attached.delete(sessionId)
        throw error
      }
    },
    'sessions.detach': ({ sessionId }, connection) => {
      const route = termRoute(sessionId, connection)
      if (route && federation) federation.detach(route, connection)
      else connection.attached.delete(sessionId)
      return OK
    },
    // Keystrokes go to the terminal panel's shells only: anything else the daemon runs is an agent
    // or the browser, reading JSON on its stdin.
    'sessions.write': async ({ sessionId, data }, connection) => {
      const route = termRoute(sessionId, connection)
      if (route && federation) return federation.onRoute(route, 'sessions.write', { sessionId: federation.routes.remoteSessionId(route), data })
      if (!terminals.owns(sessionId)) throw new Rejection('chat-session', 'this session runs in chat mode')
      await sessions.request('write', { sessionId, data })
      return OK
    },
    'sessions.resize': async ({ sessionId, cols, rows }, connection) => {
      const route = termRoute(sessionId, connection)
      if (route && federation) return federation.onRoute(route, 'sessions.resize', { sessionId: federation.routes.remoteSessionId(route), cols, rows })
      if (!terminals.owns(sessionId)) return OK
      await sessions.request('resize', { sessionId, cols, rows })
      return OK
    },
    'projects.recent': () => projects.recent(),
    'worktrees.list': () => worktrees.list(),
    'worktrees.clean': ({ paths }) => worktrees.clean(paths),
    'projects.findFile': (input, connection) => routedNode('projects.findFile', input, connection, () => findFiles(input.roots, input.path)),
    'projects.searchFiles': (input, connection) => routedNode('projects.searchFiles', input, connection, () => searchFiles(input.roots, input.query)),
    'projects.forget': ({ path }) => {
      projects.forget(path)
      return OK
    },
    'projects.config': ({ path }) => requireProjectConfigs().info(path),
    'projects.writeConfig': ({ path, config }) => requireProjectConfigs().write(path, config),
    'projects.suggestConfig': ({ path }) => suggestForProject(path),
    'projects.trustConfig': async ({ path, hash }) => {
      await requireProjectConfigs().trust(path, hash)
      return OK
    },
    'repos.recent': () => projects.recent(),
    'repos.forget': ({ path }) => {
      projects.forget(path)
      return OK
    },
    'usage.list': (params, connection) => {
      const remote = usageTarget(params, connection)
      const { windowKinds } = params
      if (remote && federation) {
        return federation.onNode(remote, 'usage.list', { windowKinds })
          .then(remoteUsage => readableUsage(connection.usageKinds, windowKinds, remoteUsage))
      }
      return readableUsage(connection.usageKinds, windowKinds, usage.list())
    },
    'usage.refresh': async (params, connection) => {
      const remote = usageTarget(params, connection)
      const { windowKinds } = params
      const readings = remote && federation
        ? await federation.onNode(remote, 'usage.refresh', { windowKinds })
        : await usage.requestRefresh()
      return readableUsage(connection.usageKinds, windowKinds, readings)
    },
    'usage.history': (filter) => { if (!analytics) throw new Rejection('usage-unavailable'); return analytics.history(filter) },
    'usage.scan': async () => { if (!analytics) throw new Rejection('usage-unavailable'); await analytics.scan(); return analytics.status() },
    'usage.forecasts': () => analytics?.forecasts(usage.list()) ?? [],
    'usage.automation': () => automation?.state() ?? { policies: [], recent: [] },
    'usage.configureAutomation': (policy) => { if (!automation) throw new Rejection('usage-unavailable'); return automation.configure(policy) },
    'usage.retryReset': async ({ id }) => { if (!automation) throw new Rejection('usage-unavailable'); return automation.retry(id) },
    'usage.useResetCredit': async ({ agent, account, requestId, creditId }) => ({ outcome: automation
      ? await automation.manual(agent, account ?? 'default', requestId, creditId) : await usage.useResetCredit(agent, requestId, creditId, account) }),
    'agents.stats': () => runs.stats(),
    'agents.conversationStats': () => turns.stats(),
    'dashboard.stats': ({ includeSmallModels, ...params }) => {
      const options = { ...params, now: Date.now() }
      const since = dashboardSince(options)
      return summarizeDashboard(runs.endedSince(since), turns.endedSince(since), options, includeSmallModels ? smallModels?.statsSince(since) : undefined)
    },
    'schedules.list': () => schedules.list(),
    'schedules.create': ({ target, notBefore }) => schedules.create(target, notBefore),
    'schedules.update': ({ id, notBefore, text }) => schedules.update(id, { notBefore, text }),
    'schedules.reorder': ({ ids }) => { schedules.reorder(ids); return OK },
    'schedules.cancel': ({ id }) => schedules.cancel(id),
    'schedules.runNow': ({ id }) => schedules.runNow(id),
    'schedules.clear': () => { schedules.clear(); return OK },
  }
}
