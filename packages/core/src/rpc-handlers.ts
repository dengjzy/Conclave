import { isCoreNode, type CoreNodeFederation } from './core-node-federation'
import { readPanes, savePanes, roomStream, RoomSummons } from './workspace-pane-store'
import { latestWorkspaceCheck } from './workspace-test-review'
import { probeApp } from './external-apps'
import { checkNodeHealth } from './node-health'
import type { WorkflowServices } from './workflow-services'
import { requireWorkbenchViewAccess } from './workbench-view-permissions'
import { readWorkRun } from './run-records'
import type { AgentCliMaintenance } from './agent-cli-maintenance'
import { suggestForProject } from './project-config-suggest'
import { EMPTY_BASELINE, type SmallModelStore } from './small-model-store'
import { boundBranches } from './worktree-bindings'
import { GitService } from './git-service'
import type { GitFavoriteStore } from './git-favorite-store'
import { randomUUID } from 'node:crypto'
import { CORE_FEATURES, DEFAULT_SPACE_ID, PROTOCOL_VERSION, spaceIdOf, type ChatItem, type Conversation, type LineEntryResult, type RpcMethod, type RpcParsedParams, type RpcResult } from '@conclave/protocol'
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
import type { ModelProviderStore } from './model-providers'
import type { AgentAccountStore } from './agent-accounts'
import type { SessionImports } from './session-imports'
import type { UsageAnalytics } from './usage-analytics'
import type { UsageAutomation } from './usage-automation'
import type { AcpRegistryService } from './acp-registry'
import { workspaceActivity, workspaceDelivery } from './workspace-observations'
import { conversationLineContext, createLineEntry, loadExitActions, runLineExit } from './line-bridge'
import { syncLineIndex } from './line-index'

type ConversationMutation = 'conversations.setAdditionalProjects' | 'conversations.rename' |
  'conversations.setPinned' | 'conversations.setArchived' | 'conversations.setPeerCli' | 'conversations.continue' |
  'conversations.handoff' | 'conversations.stop'
type GitMethod = Extract<RpcMethod, `git.${string}`>
type FileMethod = Extract<RpcMethod, `files.${string}`>
type NodeScope = { nodeId?: string; spaceId?: string }

const OK = { ok: true } as const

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
  modelProviders?: ModelProviderStore,
  sessionImports?: SessionImports,
  accounts?: AgentAccountStore,
  cliMaintenance?: AgentCliMaintenance,
  analytics?: UsageAnalytics,
  automation?: UsageAutomation,
  acpRegistry?: AcpRegistryService,
  workflowServices?: WorkflowServices,
  federation?: CoreNodeFederation,
  home = conclaveHome()
): RpcHandlers {
  const v2 = (): WorkflowServices => {
    if (!workflowServices) throw new Rejection('workflow-runs-unavailable')
    return workflowServices
  }
  const acpRegistryService = (): AcpRegistryService => {
    if (!acpRegistry) throw new Rejection('acp-registry-unavailable')
    return acpRegistry
  }
  const maintenance = (): AgentCliMaintenance => {
    if (!cliMaintenance) throw new Rejection('agent-cli-maintenance-unavailable')
    return cliMaintenance
  }
  const git = new GitService({ branches: () => boundBranches(v2().catalog.db), inUse: dir => v2().engine.usesWorktree(dir) }, conversations, gitFavorites, gitChanged)
  const requireProjectConfigs = (): ProjectConfigStore => {
    if (!projectConfigs) throw new Rejection('project-config-unavailable')
    return projectConfigs
  }
  const summons = new RoomSummons()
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
  conversations.setTitleGenerator(async (conversation, prompt) => (await quick.ask(conversation.agent, prompt,
    chatSettings.current().titleModels[conversation.agent], {
      kind: 'title', conversationId: conversation.id, baseline: () => conversations.costBaseline(conversation.id)
    }, conversations.quickProvider(conversation.id))).text)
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
  const modelProviderStore = () => {
    if (!modelProviders) throw new Rejection('model-providers-unavailable')
    return modelProviders
  }
  const pluginService = () => {
    if (!plugins) throw new Rejection('plugins-unavailable', '当前 core 不支持插件')
    return plugins
  }
  const target = (scope: NodeScope, connection: Connection) => {
    if (scope.nodeId && scope.nodeId !== 'local' && !federation) throw new Rejection('node-federation-unavailable')
    const node = federation?.target(scope, connection)
    if (node) v2().catalog.requireSpace(scope.spaceId ?? DEFAULT_SPACE_ID)
    return node
  }
  const toolkitCatalog = () => ({ servers: mcpServers?.list() ?? [], repos: skills?.list() ?? [] })
  const convRoute = (id: string, connection: Connection) =>
    connection.federated ? undefined : federation?.routes.get('conversation', id)
  const forwardImages = (remote: CoreNodeFederation, route: FederatedRoute, images: string[] | undefined) =>
    images?.length ? forwardAttachments(attachments.store, images, {
      begin: (size) => remote.onRoute(route, 'attachments.begin', { size }),
      append: (chunk) => remote.onRoute(route, 'attachments.append', chunk),
      commit: (uploadId) => remote.onRoute(route, 'attachments.commit', { uploadId })
    }) : images
  const deliveryMatter = (matterId: string | undefined, conversationId: string, connection: Connection) => {
    if (!matterId) return null
    const matter = v2().catalog.matter(matterId)
    const route = convRoute(conversationId, connection)
    const spaceId = route?.spaceId ?? spaceIdOf(conversations.get(conversationId))
    if (spaceId !== matter.spaceId) throw new Rejection('delivery-matter-mismatch')
    return matter
  }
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
    const node = v2().mesh.get(id)
    if (isCoreNode(node)) {
      if (!federation) throw new Rejection('node-federation-unavailable')
      return federation.inspect(node)
    }
    const result = await v2().mesh.testConnection(id)
    v2().changed('node', id)
    return result
  }
  const checkViewAccess = (input: { spaceId: string; conversationId?: string }, write = false) =>
    requireWorkbenchViewAccess(input, id => conversations.get(id), write)
  const optionalFeatures: Partial<Record<(typeof CORE_FEATURES)[number], boolean>> = {
    'workspace-panes': Boolean(workflowServices),
    'workspace-toolkits': Boolean(workflowServices && skills && mcpServers),
    'delivery-ledger': Boolean(workflowServices),
    'assembly-hub': Boolean(workflowServices),
    'session-retention': Boolean(sessionImports),
    'workspace-activity': Boolean(workflowServices),
    'workbench-saved-views': Boolean(workflowServices),
    'workflow-runs-v2': Boolean(workflowServices),
    'node-connection-test': Boolean(workflowServices),
    'core-node-federation': Boolean(federation),
    'remote-node-workspace': Boolean(federation),
    'workflow-completion-stage': Boolean(workflowServices),
    'workbench-stage-semantics': Boolean(workflowServices),
    plugins: Boolean(plugins),
    'plugin-recommendations': Boolean(plugins),
    'git-plugins': Boolean(plugins),
    'skills-library': Boolean(skills),
    'skills-search': Boolean(skills),
    'skills-activation': Boolean(skills),
    'mcp-servers': Boolean(mcpServers),
    'small-model-stats': Boolean(smallModels),
    'model-providers': Boolean(modelProviders),
    'agent-accounts': Boolean(accounts),
    'acp-registry': Boolean(acpRegistry)
  }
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
        const agent = input.agent ?? workflowServices?.catalog.space(spaceId ?? DEFAULT_SPACE_ID).defaultAgent ?? undefined
        return createLineEntry({ ...input, spaceId, agent }, conversations)
      }
      const result = await federation.onNode(node, 'lines.create', input)
      return { ...result, conversation: federation.saveConversation(node.id, spaceId, result.conversation) }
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
    return syncLineIndex(context.conversation, context.messages, context.location.branch, context)
  })
  return {
    'nodes.resolveMcp': ({ id, ...binding }) => v2().mesh.resolveNodeMcp(id, binding),
    'resources.resolveMcp': ({ id, ...binding }) => v2().mesh.resolveResourceMcp(id, binding),
    'nodes.list': ({ spaceId }) =>
      v2().mesh.list().filter(node => !spaceId || node.allowedSpaces === null || node.allowedSpaces.includes(spaceId))
        .map(node => federation?.describe(node) ?? node),
    'nodes.get': ({ id }) => {
      const node = v2().mesh.get(id)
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
        compatible: true, environment: checked, modelProviders: modelProviders?.list() ?? []
      } }
    },
    'nodes.save': ({ token, ...node }) => federation
      ? federation.save(node, token)
      : v2().edit('node', () => v2().mesh.save(node)),
    'nodes.delete': ({ id }) => {
      if (federation) return federation.remove(id)
      v2().mesh.delete(id)
      v2().changed('node', id)
      return OK
    },
    'nodes.leases': ({ nodeId }) => v2().mesh.leases(nodeId),
    'nodes.verifyLease': async ({ leaseId }) => {
      const released = await v2().mesh.verifyLease(leaseId)
      v2().changed('lease', leaseId)
      return { released }
    },
    'nodes.forceReleaseLease': ({ leaseId, note }) => {
      v2().mesh.forceReleaseLease(leaseId, note)
      v2().changed('lease', leaseId)
      return OK
    },
    'resources.list': ({ spaceId }) => v2().catalog.resources(spaceId),
    'resources.get': ({ id }) => v2().catalog.resource(id),
    'resources.save': input => v2().edit('resource', () => v2().catalog.saveResource(input)),
    'resources.delete': ({ id }) => {
      v2().remove('resource', id)
      return OK
    },
    'matters.list': ({ spaceId }) => v2().catalog.matters(spaceId),
    'matters.get': ({ id }) => v2().catalog.matter(id),
    'matters.save': async input => {
      const imageIds = new Set(input.media?.flatMap(media => media.attachmentId ? [media.attachmentId] : []))
      for (const id of imageIds) {
        if (!await attachments.store.info(id)) throw new Rejection('attachment-not-found', `No image ${id}`)
      }
      return v2().edit('matter', () => v2().catalog.saveMatter(input))
    },
    'matters.delete': ({ id }) => {
      v2().remove('matter', id)
      return OK
    },
    'workflows.list': ({ spaceId }) => v2().catalog.workflows(spaceId),
    'workflows.get': ({ id }) => v2().catalog.workflow(id),
    'workflows.save': input => v2().edit('workflow', () => v2().catalog.saveWorkflow(input)),
    'workflows.delete': ({ id }) => {
      v2().remove('workflow', id)
      return OK
    },
    'workbenchesV2.list': () => v2().catalog.spaces(),
    'workbenchesV2.save': input => v2().edit('space', () => v2().catalog.saveSpace(input)),
    'workbenchesV2.delete': ({ id }) => {
      if (terminalOpens.has(id)) throw new Rejection('space-in-use')
      v2().remove('space', id)
      return OK
    },
    'savedViews.list': (input) => {
      checkViewAccess(input)
      return v2().savedViews.list(input.spaceId)
    },
    'savedViews.preview': (input) => {
      checkViewAccess(input)
      return v2().savedViews.preview(input.spaceId, input)
    },
    'savedViews.save': (input) => {
      checkViewAccess(input, true)
      return v2().savedViews.save(input)
    },
    'savedViews.delete': (input) => {
      checkViewAccess(input, true)
      v2().savedViews.delete(input)
      return OK
    },
    'toolkits.list': input => v2().toolkits.list(input, toolkitCatalog()),
    'toolkits.save': input => v2().toolkits.saveBundle(input, toolkitCatalog()),
    'toolkits.activate': input => { v2().toolkits.activate(input); return OK },
    'toolkits.configureSession': ({ id, selection }, connection) => {
      if (!connection.federated) throw new Rejection('paired-node-required')
      conversations.setToolSelection(id, selection)
      return OK
    },
    'toolkits.mount': (input, connection) => {
      const id = input.conversationId
      const route = id && convRoute(id, connection)
      const chat = id ? route && federation ? federation.routes.conversation(route, federation.isOffline(route)) : conversations.get(id) : null
      if (chat && spaceIdOf(chat) !== input.spaceId) throw new Rejection('conversation-space-mismatch')
      v2().toolkits.mount(input)
      if (chat) {
        const selection = v2().toolkits.selection({ ...input, agent: chat.agent }, toolkitCatalog())
        if (route) v2().toolkits.queueSession(route.id, selection)
        else conversations.setToolSelection(chat.id, selection)
      }
      return OK
    },
    'toolkits.remove': ({ spaceId, id }) => { v2().toolkits.remove('bundle', spaceId, id); return OK },
    'externalApps.save': input => v2().toolkits.saveApp(input),
    'externalApps.remove': ({ spaceId, id }) => { v2().toolkits.remove('app', spaceId, id); return OK },
    'externalApps.probe': ({ spaceId, id }) => v2().toolkits.probe(spaceId, id),
    'externalApps.resources': ({ spaceId, nodeId }, connection) => {
      if (connection.federated && nodeId !== 'local') throw new Rejection('nested-node-federation')
      return v2().toolkits.resources(spaceId, nodeId)
    },
    'externalApps.nodeHealth': ({ url }, connection) => {
      if (!connection.federated) throw new Rejection('paired-node-required')
      return probeApp(url)
    },
    'externalApps.scanDirectory': (input, connection) => {
      if (!connection.federated) throw new Rejection('paired-node-required')
      return v2().toolkits.scanner.scan(input)
    },
    'launchRecipes.list': (input) => {
      checkViewAccess(input)
      return v2().savedViews.recipes(input.spaceId)
    },
    'launchRecipes.save': (input) => {
      checkViewAccess(input, true)
      return v2().savedViews.saveRecipe(input)
    },
    'launchRecipes.delete': (input) => {
      checkViewAccess(input, true)
      v2().savedViews.deleteRecipe(input)
      return OK
    },
    'triggers.list': ({ spaceId }) => v2().triggers.list(spaceId),
    'triggers.get': ({ id }) => v2().triggers.get(id),
    'triggers.save': input => v2().triggers.save(input),
    'triggers.delete': ({ id }) => {
      v2().triggers.remove(id)
      return OK
    },
    'triggers.fire': ({ id, eventId }) => v2().triggers.fire(id, eventId),
    'runs.start': input => v2().engine.start(input),
    'runs.get': ({ id }) => readWorkRun(v2().catalog.db, id),
    'runs.list': input => v2().catalog.runs(input),
    'runs.steps': ({ runId }) => v2().catalog.steps(runId),
    'runs.worktrees': ({ runId }) => v2().catalog.worktrees(runId),
    'runs.approve': ({ stepRunId }) => v2().engine.approve(stepRunId),
    'runs.retry': ({ stepRunId }) => v2().engine.retry(stepRunId),
    'runs.verifyStep': ({ stepRunId, note, outcome }) => v2().engine.verifyStep(stepRunId, note, outcome),
    'runs.setHumanPending': ({ stepRunId, pending }) => v2().engine.setHumanPending(stepRunId, pending),
    'runs.cancel': ({ id }) => v2().engine.cancel(id),
    'artifacts.get': ({ id }) => v2().catalog.artifact(id),
    'artifacts.list': input => v2().catalog.artifacts(input),
    'workspace.paneState': scope => {
      v2().catalog.requireSpace(scope.spaceId)
      return readPanes(v2().catalog.db, scope)
    },
    'workspace.savePanes': input => {
      v2().catalog.requireSpace(input.spaceId)
      return savePanes(v2().catalog.db, input)
    },
    'workspace.roomMessages': (scope, connection) => {
      v2().catalog.requireSpace(scope.spaceId)
      return roomStream(v2().catalog.db, scope, async id => {
        const route = convRoute(id, connection)
        if (route && federation) return federation.isOffline(route) ? [] : federation.onRoute(route, 'conversations.messages', { id: route.remoteId }).catch(() => [])
        return conversations.listAll().some(chat => chat.id === id && spaceIdOf(chat) === scope.spaceId) ? conversations.messages(id) : []
      })
    },
    'workspace.summon': (input, connection) => {
      v2().catalog.requireSpace(input.spaceId)
      if (input.matterId && v2().catalog.matter(input.matterId).spaceId !== input.spaceId) throw new Rejection('workspace-matter-mismatch')
      const id = input.conversationId
      const route = convRoute(id, connection)
      const remote = route && federation
      const chat = remote ? remote.conversations({ spaceId: input.spaceId }).find(row => row.id === id) : conversations.get(id)
      if (!chat) throw new Rejection('workspace-peer-unavailable')
      return summons.send(v2().catalog.db, input, chat, async () => {
        const message = { ref: input.id, text: input.text, queue: true }
        if (remote && route) {
          try {
            await remote.onRoute(route, 'conversations.continue', { id: route.remoteId })
            await remote.onRoute(route, 'conversations.send', { id: route.remoteId, ...message })
          } catch (error) {
            if (remote.isOffline(route)) throw new Rejection('node-offline')
            throw error
          }
        } else {
          await conversations.continue(id)
          await userActed(id, () => conversations.send(id, message.text, [], true, false, message.ref))
        }
      })
    },
    'workspace.testReview': async ({ id, matterId }, connection) => {
      const matter = deliveryMatter(matterId, id, connection)
      const review = await routed('workspace.testReview', { id }, connection, async () => {
        const check = latestWorkspaceCheck(id, conversations.chatPage(id).items, terminals.list())
        if (!check) return null
        if (check.terminalId) {
          const output = await terminals.read(id, check.terminalId, 1500).catch(() => null)
          if (output?.output.trim()) check.summary = output.output.trim()
        }
        return { check, folders: await conversations.changes(id) }
      })
      if (matter && review) v2().deliveries.captureReview(matter.spaceId, matter.id, id, review)
      return review
    },
    'workspace.activity': ({ spaceId, countsOnly }, connection) => workspaceActivity(
      v2().catalog, spaceId, countsOnly ?? false, sessions, environment, conversations.listAll(), terminals.list(),
      v2().mesh.list().map(node => federation?.describe(node) ?? node), connection.federated ? undefined : federation
    ),
    'deliveries.targets': ({ spaceId }) => v2().deliveries.targets(spaceId),
    'deliveries.saveTarget': input => v2().deliveries.saveTarget(input),
    'deliveries.removeTarget': input => v2().deliveries.removeTarget(input),
    'deliveries.list': input => v2().deliveries.list(input),
    'deliveries.materials': ({ spaceId, matterId }) => v2().deliveries.materials(spaceId, matterId),
    'deliveries.draft': input => v2().deliveries.draft(input),
    'deliveries.preview': input => v2().deliveries.preview(input),
    'deliveries.confirm': input => v2().deliveries.confirm(input),
    'deliveries.backfill': input => v2().deliveries.backfill(input),
    'deliveries.ingest': input => v2().deliveries.ingest(input),
    'workspace.delivery': ({ spaceId }, connection) => workspaceDelivery(
      v2().catalog, conversations, spaceId, connection.federated ? undefined : federation
    ),
    'peer.messages': ({ runId }) => v2().peers.messages(runId),
    'peer.list': input => v2().peers.list(input),
    'peer.send': input => v2().peers.send(input),
    'peer.done': input => v2().peers.done(input),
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
      const matter = input.kind === 'conversation' ? deliveryMatter(deliveryMatterId, input.id, connection) : null
      if (matter && input.action.kind !== 'commit') throw new Rejection('delivery-matter-mismatch')
      const result = await routedGit('git.execute', input, connection, () => git.execute(input, input.action))
      if (remote) gitChanged()
      if (matter && result.commit && input.action.kind === 'commit') {
        v2().deliveries.recordCommit({ spaceId: matter.spaceId, matterId: matter.id, project: input.project, message: input.action.message, sha: result.commit })
      }
      return result
    },
    'git.outgoing': (input, connection) => routedGit('git.outgoing', input, connection, () => git.outgoing(input, input.remote, input.name)),
    'git.commitMessage': (input, connection) => routedGit('git.commitMessage', input, connection, async () => {
      const { agent, dir } = git.writer(input)
      const context = await commitContext(dir)
      const conversationId = input.kind === 'conversation' ? input.id : null
      const answer = await quick.ask(agent, commitMessagePrompt(context), input.model, {
        kind: 'commitMessage', conversationId,
        baseline: () => conversationId ? conversations.costBaseline(conversationId) : EMPTY_BASELINE
      }, conversationId ? conversations.quickProvider(conversationId) : undefined)
      return { message: cleanCommitMessage(answer.text), model: answer.model }
    }),
    'system.hello': async () => {
      const daemonFeatures = await sessions.features?.()
      const native: Partial<Record<(typeof CORE_FEATURES)[number], boolean>> = {
        'rust-daemon': daemonFeatures?.includes('rust-daemon') ?? false,
        'native-io': Boolean(resolveNativeBinary('conclave-io'))
      }
      const features = CORE_FEATURES.filter(feature => (native[feature] ?? optionalFeatures[feature]) !== false)
      return { protocolVersion: PROTOCOL_VERSION, serverVersion: packageJson.version, features }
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
    'intake.list': async ({ spaceId }) => v2().intake.list(spaceId),
    'intake.save': async input => v2().intake.save(input),
    'intake.check': async ({ spaceId, id }) => v2().intake.check(spaceId, id),
    'intake.remove': async ({ spaceId, id }) => v2().intake.remove(spaceId, id),
    'intake.webhookKey': async ({ spaceId, id }) => v2().intake.webhookKey(spaceId, id),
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
      const result = await federation.onNode(node, 'sessionImports.import', { sessions })
      const remote = result.conversations.map(conversation => federation.saveConversation(node.id, spaceId, conversation))
      return { conversations: remote }
    },
    'sessionImports.delete': async ({ agent, sessionId }) => {
      await imports().deleteSessionSource(agent, sessionId)
      return OK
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
    'modelProviders.list': (scope, connection) => {
      const node = target(scope, connection)
      return node && federation ? federation.onNode(node, 'modelProviders.list', {}) : modelProviderStore().list()
    },
    'modelProviders.save': ({ nodeId, spaceId, ...input }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      return node && federation ? federation.onNode(node, 'modelProviders.save', input) : modelProviderStore().save(input)
    },
    'modelProviders.remove': async ({ id, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      if (node && federation) return federation.onNode(node, 'modelProviders.remove', { id })
      await modelProviderStore().remove(id)
      return OK
    },
    'modelProviders.probe': ({ id, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      return node && federation ? federation.onNode(node, 'modelProviders.probe', { id }) : modelProviderStore().probe(id)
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
    'system.agentCliStatus': ({ agent, refresh }) => maintenance().list(agent, refresh),
    'system.upgradeAgentCli': ({ agent }) => maintenance().upgrade(agent),
    'system.upgradeAllAgentClis': ({ agents }) => maintenance().upgradeAll(agents),
    'system.cancelAgentCliUpgrade': ({ agent }) => maintenance().cancel(agent),
    'system.nodeHealth': () => checkNodeHealth(sessions),
    'system.environment': ({ refresh }) => environment.check(refresh ?? false),
    'agent.smokeTest': ({ agent }) => runAgentSmokeTest(agent, environment),
    'system.installAgentCli': ({ agent }) => cliInstaller.install(agent),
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
    'conversations.create': async ({ agent, projectPaths, allowBypass, nodeId, spaceId, toolkit, toolSelection, ...start }, connection) => {
      const selected = toolkit ? v2().toolkits.selection({ ...toolkit, agent, spaceId: spaceId ?? DEFAULT_SPACE_ID }, toolkitCatalog()) ?? undefined
        : connection.federated ? toolSelection : undefined
      const options = { ...start, toolSelection: selected }
      const node = target({ nodeId, spaceId }, connection)
      if (!node || !federation) return conversations.create(agent, projectPaths, allowBypass, { ...options, spaceId })
      if (options.helperOf) throw new Rejection('node-remote-helper-unsupported')
      const remote = await federation.onNode(node, 'conversations.create', { agent, projectPaths, allowBypass, ...start, toolSelection: selected })
      return federation.saveConversation(node.id, spaceId, remote)
    },
    'conversations.chatCatalog': ({ agent, modelProvider, nodeId, spaceId }, connection) => {
      const node = target({ nodeId, spaceId }, connection)
      return node && federation
        ? federation.onNode(node, 'conversations.chatCatalog', { agent, modelProvider })
        : conversations.chatCatalog(agent, modelProvider)
    },
    'conversations.translate': (input, connection) => routed('conversations.translate', input, connection, () => {
      const { id, text, to, model } = input
      return translations.translate(conversations.get(id).agent, text, to, model, { kind: 'translation', conversationId: id, baseline: () => conversations.costBaseline(id) }, conversations.quickProvider(id))
    }),
    'conversations.setAdditionalProjects': (input, connection) => updateRemote('conversations.setAdditionalProjects', input, connection, async () => conversations.setAdditionalProjects(input.id, input.projectPaths)),
    'conversations.rename': (input, connection) => updateRemote('conversations.rename', input, connection, async () => conversations.rename(input.id, input.title)),
    'conversations.setPinned': (input, connection) => updateRemote('conversations.setPinned', input, connection, async () => conversations.setPinned(input.id, input.pinned)),
    'conversations.setArchived': (input, connection) => updateRemote('conversations.setArchived', input, connection, async () => conversations.setArchived(input.id, input.archived)),
    'conversations.setPeerCli': (input, connection) => updateRemote('conversations.setPeerCli', input, connection, async () => conversations.setPeerCli(input.id, input.enabled)),
    'conversations.continue': (input, connection) => updateRemote('conversations.continue', input, connection, () => userActed(input.id, () => conversations.continue(input.id, input.allowBypass))),
    'conversations.handoff': async (input, connection) => {
      const { id, agent, note, stopRunning, allowBypass, permissionMode, model, effort, references, nodeId, modelProvider, projectPaths } = input
      const route = convRoute(id, connection)
      const current = route && federation ? federation.routes.conversation(route, federation.isOffline(route)) : conversations.get(id)
      const destination = nodeId ?? route?.nodeId ?? 'local'
      const spaceId = spaceIdOf(current)
      if (destination === (route?.nodeId ?? 'local') && modelProvider === undefined && projectPaths === undefined) {
        return updateRemote('conversations.handoff', { id, agent, note, stopRunning, allowBypass, permissionMode, model, effort, references }, connection, () =>
          conversations.handoff(id, agent, note, stopRunning, allowBypass, { permissionMode, model, effort, references }))
      }
      const node = target({ nodeId: destination, spaceId }, connection)
      if (current.workflowManaged || current.taskId || current.workspaceReadOnly) throw new Rejection('read-only-workspace')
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
      const paths = projectPaths ?? (destination === (route?.nodeId ?? 'local') ? current.projectPaths : [])
      const options = { deferStart: true, permissionMode: permissionMode ?? undefined, model: model ?? undefined, effort: effort ?? undefined, modelProvider, lineEntry: current.lineEntry }
      const ref = randomUUID()
      if (node && federation) {
        const created = await federation.onNode(node, 'conversations.create', { agent, projectPaths: paths, allowBypass, ...options })
        const mapped = federation.saveConversation(node.id, spaceId, created)
        const started = await federation.onNode(node, 'conversations.submit', { id: created.id, ref, text })
        return federation.saveConversation(node.id, mapped.spaceId, started)
      }
      const created = await conversations.create(agent, paths, allowBypass, { ...options, spaceId })
      return conversations.submit(created.id, { ref, text })
    },
    'conversations.fork': async (input, connection) => {
      const { id, stageId, itemId, agent, context } = input
      const route = convRoute(id, connection)
      if (!route || !federation) return conversations.fork(id, stageId, itemId, { agent, context })
      const remote = await federation.onRoute(route, 'conversations.fork', { ...input, id: route.remoteId })
      return federation.saveConversation(route.nodeId, route.spaceId, remote)
    },
    'conversations.setOption': (input, connection) => routed('conversations.setOption', input, connection, async () => {
      await conversations.setOption(input.id, input.option, input.value)
      return OK
    }),
    'conversations.send': async (input, connection) => {
      const { id, text, images, queue, steer, ref, references } = input
      const route = convRoute(id, connection)
      if (route && federation) {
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
      } else await conversations.delete(id)
      return OK
    },
    'conversations.messages': async (input, connection) => (await routed('conversations.messages', input, connection, () => conversations.messages(input.id)))
      .map(message => ({ ...message, conversationId: input.id })),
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
      const matter = deliveryMatter(deliveryMatterId, input.id, connection)
      const result = await routed('conversations.diff', input, connection, () => conversations.diff(input.id, input.project, input.file))
      if (matter && result.diff) v2().deliveries.capturePatch(matter.spaceId, matter.id, input.id, input.project, input.file, result.diff)
      return result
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
      if (spaceId && workflowServices) workflowServices.catalog.requireSpace(spaceId)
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
    'usage.list': ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, usage.list()),
    'usage.refresh': async ({ windowKinds }, connection) => readableUsage(connection.usageKinds, windowKinds, await usage.requestRefresh()),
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
