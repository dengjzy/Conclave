import { assemblyRpcMethods } from './assembly'
import { peerRpcMethods } from './peer-rpc'
import { workflowNotifications, workflowRpcMethods } from './workflow-rpc'
import { z } from 'zod'
import { ChatReference } from './chat-reference'
import { GitTarget, GitBranch, GitStatus, GitHistory, GitDetail, GitComparison, GitAction, GitResult, GitOutgoing } from './git'
import { AgentKind } from './agent'
import { ATTACHMENT_CHUNK_BYTES, AttachmentId, AttachmentInfo, Base64Chunk, MAX_ATTACHMENT_BYTES, MAX_CHAT_IMAGES } from './attachments'
import { PluginId, PluginInfo, PluginInstallSource, PluginVersion, RecommendedPlugin } from './plugin'
import { Node, NodeRuntimeHealth } from './execution-node'
import { SpaceId } from './workbench'
import { TurnCheckpoint } from './checkpoint'
import { AcpInstalledAgent, AcpRegistryEntry } from './acp-registry'
import { AgentUsage, ResetCreditOutcome } from './usage'
import { UsageFilter, UsageHistory, UsageScanStatus, UsageForecast, UsageAutomationPolicy, UsageAutomationState } from './usage-analytics'
import { AgentStats, ConversationStats } from './agent-stats'
import { DashboardParams, DashboardStats } from './dashboard'
import { MAX_CONVERSATION_PROJECTS, CommitPushResult, CommitResult, Conversation, ConversationConfiguration, ConversationMessage, ConversationSearchHit, ConversationStage, ProjectBranches, ProjectHead, PushResult } from './conversation'
import { ChatCatalog, ChatDecision, ChatItemList, ChatOption, ChatPermissionMode, ChatSettings, ChatStageOptions, ContextReceipt } from './chat'
import { TranslateLanguage, Translation } from './translation'
import { FileDiff, FolderChanges } from './changes'
import { Terminal, TerminalCommand, TerminalCommandFields, TerminalOutput, TerminalRun } from './terminal'
import { PortList, PortRef } from './ports'
import { ProjectConfig, ProjectConfigInfo } from './project-config'
import { ChatCommandFields, SavedChatCommand } from './chat-commands'
import { ProjectFileMatch } from './project-files'
import { DirectoryListing, FileRead, FileWrite, MAX_FILE_PREVIEW_BYTES, ResolvedFile } from './files'
import { ManagedWorktree, WorktreeCleanResult } from './worktree'
import { ComputerAwakeMode, ComputerAwakeStatus } from './awake'
import { AgentCliStatus, AgentCliUpgrade } from './agent-cli'
import { Environment } from './environment'
import { RequestedTarget, ScheduledRun, ScheduledRunList } from './schedule'
import { WireEntry, WirePage, WireUsage } from './wire'
import { CommitSha, RecommendedSkillRepo, SkillActivation, SkillRepo, SkillRepoId, SkillSearchResult, SkillUpdateCheck } from './skills'
import { McpImportCandidate, McpImportItem, McpProbe, McpServer, McpServerInput, McpServerName } from './mcp'
import { ModelProvider, ModelProviderId, ModelProviderInput, ModelProviderProbe } from './model-provider'
import { AgentAccount, AgentAccountId, AgentAccounts } from './agent-account'
import { ExternalSession, ExternalSessionRef } from './session-import'
import { AgentSmokeTestResult } from './agent-smoke-test'
import { workspaceRpcMethods } from './workspace-rpc'
import { toolkitRpcMethods, toolkitNotifications, ToolkitContext, ToolSelection } from './workspace-toolkits'
import { savedWorkbenchNotifications, savedWorkbenchRpcMethods } from './saved-workbench-rpc'
import { LineEntryRequest, LineEntryResult, LineExitAction, LineExitOutcome, LineIndexSnapshot } from './lines'
import { LineOrigin } from './line-origin'

// Bump only for breaking changes; additive optional fields keep the version.
export const PROTOCOL_VERSION = 19

const NodeScope = z.object({ nodeId: Node.shape.id.optional(), spaceId: SpaceId.optional() })
export const FilePreviewRequest = NodeScope.extend({ path: z.string().min(1).refine(value => !value.includes('\0')) })
export type FilePreviewRequest = z.infer<typeof FilePreviewRequest>
const SessionRef = z.object({ sessionId: z.string().min(1) })
const Ok = z.object({ ok: z.literal(true) })
const AccountRef = z.object({ agent: AgentKind, id: AgentAccountId })
const ConversationRef = z.object({ id: z.string().uuid() })
const FileScopeParams = z.object({ ...NodeScope.shape, conversationId: z.string().uuid().optional(), roots: z.array(z.string().min(1).max(32_768)).min(1).max(20).optional() })
// The usage window kinds this client reads; an older client names none, and reads session and weekly.
const UsageParams = z.object({ ...NodeScope.shape, windowKinds: z.array(z.string()).optional() })
export const CORE_FEATURES = [
  'conversation-session-cleanup', 'chat-references', 'conversation-references', 'chat-options',
  'chat-images', 'conversation-branches', 'conversation-git-anchors', 'conversation-commit-push', 'conversation-projects',
  'conversation-pin', 'handoff-model', 'handoff-mode', 'chat-commands', 'file-mentions', 'plan-modes',
  'conversation-fork', 'conversation-configuration', 'conversation-commit-steps', 'conversation-worktrees',
  'conversation-start-branch', 'deferred-conversation-start', 'conversation-archive', 'translate',
  'release-idle-chats', 'durable-initial-message', 'conversation-stats', 'prompt-suggestions',
  'wire-log', 'session-import', 'turn-checkpoints', 'line-bridge', 'context-receipt', 'worktrees',
  'find-file', 'git-management', 'git-commit-branches', 'commit-message',
  'git-commit-actions', 'file-editor', 'file-preview', 'git-update',
  'git-push-target', 'git-favorites', 'project-files', 'project-config',
  'project-config-edit', 'terminal-commands', 'agent-terminals', 'terminal-color-prompt',
  'ports', 'keep-awake', 'rust-daemon', 'native-io', 'environment', 'agent-cli-installation',
  'agent-cli-maintenance', 'node-agent-cli-maintenance', 'agent-compatibility', 'antigravity-client-bypass', 'freehand-agent', 'acp-registry', 'agent-accounts',
  'usage-limit', 'agent-stats', 'small-model-stats', 'usage-analytics',
  'schedules', 'schedule-images', 'plugins', 'plugin-recommendations',
  'git-plugins', 'skills-library', 'skills-search', 'skills-activation',
  'mcp-servers', 'node-connection-test', 'core-node-federation', 'core-node-endpoints', 'remote-node-workspace',
  'remote-file-preview', 'session-retention', 'node-build-info'
] as const

// Whether a start may offer running with nothing asked and nothing sandboxed; the conversation
// keeps what its latest start said.
const AllowBypass = z.boolean().optional()
// The mode, model and effort an agent takes over with; absent keeps what it last ran in this chat.
const HandoffOptions = ChatStageOptions.pick({ permissionMode: true, model: true, effort: true }).extend({ clientBypass: z.boolean().optional(), references: z.array(ChatReference).max(1000).optional() })
// One page of a conversation's chat history; `before` fetches the page older than it, null when none is left.
const ChatPage = z.object({ items: ChatItemList, before: z.string().nullable() })

export const rpcMethods = {
  ...workflowRpcMethods,
  ...peerRpcMethods,
  ...assemblyRpcMethods,
  ...workspaceRpcMethods,
  ...toolkitRpcMethods,
  ...savedWorkbenchRpcMethods,
  'plugins.recommended': { params: z.object({}), result: z.array(RecommendedPlugin) },
  'plugins.installRecommended': { params: z.object({ id: PluginId }), result: PluginInfo },
  'plugins.list': { params: z.object({}), result: z.array(PluginInfo) },
  'plugins.install': { params: z.object({ source: PluginInstallSource }), result: PluginInfo },
  'plugins.update': { params: z.object({ id: PluginId }), result: PluginInfo },
  'plugins.reload': { params: z.object({ id: PluginId }), result: PluginInfo },
  'plugins.setEnabled': { params: z.object({ id: PluginId, enabled: z.boolean() }), result: PluginInfo },
  'plugins.rollback': { params: z.object({ id: PluginId, version: PluginVersion }), result: PluginInfo },
  'plugins.uninstall': { params: z.object({ id: PluginId }), result: Ok },
  'git.status': { params: GitTarget, result: GitStatus },
  'git.favorite': { params: GitTarget.extend({ ref: GitBranch.shape.ref, favorite: z.boolean() }), result: Ok },
  'git.history': { params: GitTarget.extend({ ref: z.string(), query: z.string().max(500).default(''), offset: z.number().int().nonnegative().default(0), tips: z.array(z.string()).optional() }), result: GitHistory },
  'git.detail': { params: GitTarget.extend({ sha: z.string(), parent: z.string().optional() }), result: GitDetail },
  // The local and remote branches holding a commit, apart from its detail: on a large repository
  // walking every branch takes a moment the detail need not wait for.
  'git.containing': { params: GitTarget.extend({ sha: z.string() }), result: z.array(z.object({ name: z.string(), remote: z.boolean() })) },
  'git.diff': { params: GitTarget.extend({ base: z.string().nullable(), sha: z.string(), file: z.string() }), result: FileDiff },
  'git.compare': { params: GitTarget.extend({ ref: z.string(), direct: z.boolean().default(false) }), result: GitComparison },
  'git.execute': { params: GitTarget.extend({ action: GitAction, deliveryMatterId: z.string().uuid().optional() }), result: GitResult },
  // Needs git-push-target.
  'git.outgoing': { params: GitTarget.extend({ remote: z.string().min(1).max(200), name: z.string().min(1).max(500) }), result: GitOutgoing },
  // A message for committing everything the repo holds, written by the target's agent from the diff,
  // the project's commit rules and its last commits, as a quick request on the model picked (else
  // its cheapest). Needs commit-message.
  'git.commitMessage': { params: GitTarget.extend({ model: z.string().trim().min(1).max(200).optional() }), result: z.object({ message: z.string(), model: z.string().nullable() }) },
  'system.hello': {
    params: z.object({ protocolVersion: z.number().int() }),
    result: z.object({
      protocolVersion: z.number().int(),
      serverVersion: z.string(),
      commit: z.string().optional(),
      builtAt: z.string().optional(),
      features: z.array(z.string()).optional()
    })
  },
  'system.nodeHealth': { params: z.object({}), result: NodeRuntimeHealth },
  'system.awakeStatus': { params: z.object({}), result: ComputerAwakeStatus },
  // Each takes the conversation whose folders the files belong to, or the folders themselves
  // (feature project-files); one of the two.
  'files.resolve': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: ResolvedFile.nullable() },
  'files.read': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: FileRead },
  'files.list': { params: FileScopeParams.extend({ path: z.string().min(1).max(32_768) }), result: DirectoryListing },
  'files.write': {
    params: FileScopeParams.extend({ path: z.string().min(1).max(32_768), text: z.string().max(MAX_FILE_PREVIEW_BYTES), expectedMtimeMs: z.number().nullable() }),
    result: FileWrite
  },
  'system.setAwakeMode': { params: z.object({ mode: ComputerAwakeMode }), result: ComputerAwakeStatus },
  'system.chatSettings': { params: z.object({}), result: ChatSettings },
  'system.setChatSettings': { params: ChatSettings.partial(), result: ChatSettings },
  'skills.list': { params: z.object({}), result: z.array(SkillRepo) },
  'skills.recommended': { params: z.object({}), result: z.array(RecommendedSkillRepo) },
  // Searches the open skills.sh registry (feature skills-search); results install over the same
  // git path as the rest, so a hit is the repository the skill lives in, not the skill alone.
  'skills.search': { params: z.object({ query: z.string().trim().min(1).max(200) }), result: z.array(SkillSearchResult) },
  // Clones the repository and pins it at its head; https only.
  'skills.install': { params: z.object({ url: z.string().trim().min(1).max(500) }), result: SkillRepo },
  'skills.setActivation': { params: z.object({ id: SkillRepoId, activation: SkillActivation }), result: SkillRepo },
  // The README at the pinned commit, for the user to read before relying on third-party skills.
  'skills.readme': { params: z.object({ id: SkillRepoId }), result: z.object({ text: z.string().nullable() }) },
  // Fetches and tells what an update would bring, without moving the pin.
  'skills.checkUpdate': { params: z.object({ id: SkillRepoId }), result: SkillUpdateCheck },
  // Moves the pin to the commit the user saw in the check.
  'skills.update': { params: z.object({ id: SkillRepoId, commit: CommitSha, allowUnavailable: z.boolean().optional() }), result: SkillRepo },
  'skills.rollback': { params: z.object({ id: SkillRepoId }), result: SkillRepo },
  'skills.remove': { params: z.object({ id: SkillRepoId }), result: Ok },
  'mcpServers.list': { params: z.object({}), result: z.array(McpServer) },
  // Adds a server, or replaces one (previousName), from the next start of each agent it goes to.
  'mcpServers.save': { params: McpServerInput, result: McpServer },
  'mcpServers.setEnabled': { params: z.object({ name: McpServerName, enabled: z.boolean() }), result: McpServer },
  'mcpServers.remove': { params: z.object({ name: McpServerName }), result: Ok },
  // Connects to a saved server as an agent would and lists its tools.
  'mcpServers.probe': { params: z.object({ name: McpServerName }), result: McpProbe },
  // The servers Claude, Codex and Cursor have in their own configuration, and taking some in.
  'mcpServers.importable': { params: z.object({}), result: z.array(McpImportCandidate) },
  'mcpServers.import': { params: z.object({ items: z.array(McpImportItem).min(1).max(64), agents: z.array(AgentKind) }), result: z.array(McpServer) },
  // Sessions Claude Code and Codex ran outside Conclave, newest first; importing one again brings in
  // what it added since.
  'sessionImports.list': { params: NodeScope, result: z.object({ sessions: z.array(ExternalSession) }) },
  'sessionImports.import': { params: NodeScope.extend({ sessions: z.array(ExternalSessionRef).min(1).max(100) }), result: z.object({ conversations: z.array(Conversation) }) },
  'sessionImports.delete': { params: NodeScope.extend({ agent: AgentKind, sessionId: z.string() }), result: Ok.extend({ status: z.enum(['deleted', 'not-found', 'unsupported']).optional() }) },
  'sessionImports.sync': { params: NodeScope.extend({ conversationId: z.string() }), result: z.object({ synced: z.boolean() }) },
  'modelProviders.list': { params: NodeScope, result: z.array(ModelProvider) },
  // Adds a provider (id null) or replaces one, from the next start of each agent on it.
  'modelProviders.save': { params: ModelProviderInput.extend(NodeScope.shape), result: ModelProvider },
  'modelProviders.remove': { params: NodeScope.extend({ id: ModelProviderId }), result: Ok },
  // One small request per endpoint and model, as an agent would send it.
  'modelProviders.probe': { params: NodeScope.extend({ id: ModelProviderId }), result: ModelProviderProbe },
  'accounts.list': { params: z.object({}), result: AgentAccounts },
  // Adds an account and signs it in, in a terminal (terminals.*) the user follows; the account is
  // there, signed out, until the sign-in ends well.
  'accounts.add': { params: z.object({ agent: AgentKind, label: z.string().trim().max(60).nullable() }), result: z.object({ account: AgentAccount, terminal: Terminal }) },
  // Signs an account in again, in a terminal.
  'accounts.login': { params: AccountRef, result: Terminal },
  'accounts.rename': { params: AccountRef.extend({ label: z.string().trim().max(60).nullable() }), result: AgentAccount },
  // Signs it out and drops its folder; the default account stays.
  'accounts.remove': { params: AccountRef, result: Ok },
  // The account the agent's next processes start on; those running keep theirs.
  'accounts.activate': { params: AccountRef, result: AgentAccounts },
  'accounts.setAutoSwitch': { params: z.object({ autoSwitch: z.boolean() }), result: AgentAccounts },
  // What of git and the agent CLIs core finds on its path; the last answer, unless asked to look again.
  'system.environment': { params: NodeScope.extend({ refresh: z.boolean().optional() }), result: Environment },
  'agent.smokeTest': { params: z.object({ agent: AgentKind.optional() }), result: AgentSmokeTestResult },
  'system.agentCliStatus': { params: NodeScope.extend({ agent: AgentKind.optional(), refresh: z.boolean().optional() }), result: z.array(AgentCliStatus) },
  'system.upgradeAgentCli': { params: NodeScope.extend({ agent: AgentKind }), result: AgentCliUpgrade },
  'system.upgradeAllAgentClis': { params: NodeScope.extend({ agents: z.array(AgentKind).optional() }), result: z.object({ queued: z.array(AgentKind) }) },
  'system.cancelAgentCliUpgrade': { params: NodeScope.extend({ agent: AgentKind }), result: AgentCliStatus },
  'system.installAgentCli': { params: NodeScope.extend({ agent: AgentKind }), result: Terminal },
  'acpRegistry.search': { params: z.object({ query: z.string().max(200).optional(), refresh: z.boolean().optional() }), result: z.array(AcpRegistryEntry) },
  'acpRegistry.list': { params: z.object({}), result: z.array(AcpInstalledAgent) },
  'acpRegistry.install': { params: z.object({ id: z.string().min(1).max(128) }), result: AcpInstalledAgent },
  'acpRegistry.update': { params: z.object({ id: z.string().min(1).max(128) }), result: AcpInstalledAgent },
  'acpRegistry.uninstall': { params: z.object({ id: z.string().min(1).max(128) }), result: Ok },
  'system.pickFolder': {
    params: z.object({ defaultPath: z.string().optional(), title: z.string().optional() }),
    result: z.object({ path: z.string().nullable() })
  },
  'fs.listDirectories': {
    params: z.object({ ...NodeScope.shape, path: z.string().optional() }),
    result: z.object({
      current: z.string(),
      parent: z.string().nullable(),
      directories: z.array(z.object({ name: z.string(), path: z.string(), isGit: z.boolean() }))
    })
  },
  'fs.createDirectory': {
    params: z.object({ ...NodeScope.shape, path: z.string().trim().min(1).max(32_768) }),
    result: z.object({ path: z.string(), created: z.boolean() })
  },
  'fs.validatePath': {
    params: z.object({ ...NodeScope.shape, path: z.string() }),
    result: z.object({ valid: z.boolean(), exists: z.boolean(), isDirectory: z.boolean(), isGit: z.boolean() })
  },
  // A conversation's wire log: one stage's page (the newest stage without stageId), and the stages that have one.
  'debug.wire': { params: ConversationRef.extend({ stageId: z.string().optional(), before: z.number().int().nonnegative().optional() }), result: WirePage },
  // New entries of the conversation's wire log arrive as debug.wireEntries while watched.
  'debug.watchWire': { params: ConversationRef, result: Ok },
  'debug.unwatchWire': { params: ConversationRef, result: Ok },
  'debug.wireUsage': { params: z.object({}), result: WireUsage },
  // Deletes every wire log; what is left, which a stage still writing may already have added to.
  'debug.clearWire': { params: z.object({}), result: WireUsage },
  'lines.create': { params: LineEntryRequest, result: LineEntryResult },
  'lines.index': { params: ConversationRef, result: LineIndexSnapshot },
  'lines.exits': { params: ConversationRef.partial(), result: z.array(LineExitAction) },
  'lines.runExit': { params: ConversationRef.extend({ actionId: z.string().min(1) }), result: LineExitOutcome },
  'conversations.list': { params: NodeScope.extend({ includeTasks: z.boolean().optional(), includeSquads: z.boolean().optional(), includeDelegates: z.boolean().optional() }), result: z.array(Conversation) },
  'conversations.get': { params: ConversationRef, result: Conversation },
  'conversations.configuration': { params: ConversationRef, result: ConversationConfiguration },
  // A parent's helper, reached here because list and search exclude it. Needs conversation-helper.
  'conversations.helper': { params: ConversationRef, result: Conversation.nullable() },
  'conversations.create': {
    // permissionMode, model and effort: what the first start begins with, from what the agent has.
    params: z.object({
      agent: AgentKind,
      // Primary (cwd) first; other directories are available to the agent in place.
      projectPaths: z.array(z.string().trim().min(1)).max(MAX_CONVERSATION_PROJECTS),
      // Each project, which must then be a git repo, gets a worktree on a new branch from its HEAD,
      // and the conversation works there instead. Needs conversation-worktrees.
      worktree: z.boolean().optional(),
      // The primary project's branch, by full name (refs/heads/… or refs/remotes/…): with a
      // worktree, the one it starts from (a remote one fetched first); without, the one the project
      // is switched to before the agent starts, as conversations.switchBranch would. Needs
      // conversation-start-branch.
      branch: z.string().trim().max(500).regex(/^(?:HEAD|refs\/(?:heads|remotes)\/\S+)$/).optional(),
      allowBypass: AllowBypass,
      // Older clients sent 'bypass' for the Antigravity option labelled Auto.
      clientBypass: z.boolean().optional(),
      permissionMode: ChatPermissionMode.optional(),
      deferStart: z.boolean().optional(),
      lineEntry: z.boolean().optional(),
      origin: LineOrigin.optional(),
      peerCliEnabled: Conversation.shape.peerCliEnabled,
      peerCliTargets: Conversation.shape.peerCliTargets,
      helperOf: z.string().uuid().optional(),
      toolkit: ToolkitContext.pick({ tabId: true, recipeId: true }).optional(),
      toolSelection: ToolSelection.optional(),
      model: z.string().trim().min(1).max(200).optional(),
      effort: z.string().trim().min(1).max(200).optional(),
      agentPreset: z.string().trim().min(1).max(100).optional(),
      // Retired v19 selection: only omitted or null is accepted by current Core.
      modelProvider: ModelProviderId.nullable().optional(),
      ...NodeScope.shape
    }),
    result: Conversation
  },
  // What the agent offers a new chat: the models its latest chat stage listed, or, when it never
  // ran one, what it lists when asked. The retired v19 selection only serves param validation.
  'conversations.chatCatalog': { params: NodeScope.extend({ agent: AgentKind, modelProvider: ModelProviderId.optional(), refresh: z.boolean().optional() }), result: ChatCatalog.nullable() },
  // A reply of the conversation's put into another language by its own agent, on the smallest model
  // it has, in a one-off request with no tools that is kept nowhere. Needs translate.
  // model: the one the user picked for translating with this agent; without it, quickModel's.
  'conversations.translate': { params: ConversationRef.extend({ text: z.string().min(1).max(60_000), to: TranslateLanguage, model: z.string().trim().min(1).max(200).optional() }), result: Translation },
  // Replaces every project but the primary (see checkEditAdditionalProjects); an idle chat agent
  // restarts on its session to be given them.
  'conversations.setAdditionalProjects': {
    params: ConversationRef.extend({ projectPaths: z.array(z.string().trim().min(1)).max(MAX_CONVERSATION_PROJECTS - 1) }),
    result: Conversation
  },
  'conversations.rename': { params: ConversationRef.extend({ title: z.string().trim().min(1).max(200) }), result: Conversation },
  // Keeps it at the top of the conversation list, without counting as activity.
  'conversations.setPinned': { params: ConversationRef.extend({ pinned: z.boolean() }), result: Conversation },
  'conversations.setPeerCli': {
    params: ConversationRef.extend({ enabled: z.boolean(), targets: Conversation.shape.peerCliTargets }),
    result: Conversation
  },
  // Puts a free conversation away, read-only, or takes it out again. Its agent must be idle, and is
  // let go. Needs conversation-archive.
  'conversations.setArchived': { params: ConversationRef.extend({ archived: z.boolean() }), result: Conversation },
  'conversations.continue': { params: ConversationRef.extend({ allowBypass: AllowBypass }), result: Conversation },
  'conversations.handoff': {
    params: ConversationRef.extend({ agent: AgentKind, note: z.string().max(10000), stopRunning: z.boolean(), allowBypass: AllowBypass, nodeId: Node.shape.id.optional(), modelProvider: ModelProviderId.nullable().optional(), projectPaths: z.array(z.string().trim().min(1)).max(MAX_CONVERSATION_PROJECTS).optional() }).extend(HandoffOptions.shape),
    result: Conversation
  },
  // A new conversation holding the chat up to a message: through the turn an agent's message
  // belongs to, or up to (not including) a user message, which the client then offers in the new
  // chat's input. The agent at the point goes on, taking its own session over where it can, so the
  // new agent remembers what the chat shows and no more. `agent` picks another agent to go on
  // instead, which starts from a record of the copied chat; `context: 'record'` asks for that
  // record even when the agent could take its own session over.
  'conversations.fork': {
    params: ConversationRef.extend({
      stageId: z.string().uuid(),
      itemId: z.string().min(1),
      agent: AgentKind.optional(),
      context: z.enum(['session', 'record']).optional()
    }),
    result: Conversation
  },
  // A message for the agent, text and/or images already uploaded (attachments.commit),
  // in the order they show. With queue, one sent while a turn runs waits its turn behind any
  // already waiting; with steer, it goes into the running turn (state.steerable says whether the
  // agent takes that); with neither, the agent must be idle.
  'conversations.send': {
    params: ConversationRef.extend({
      text: z.string().trim().max(100000),
      images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
      queue: z.boolean().optional(),
      ref: z.string().uuid().optional(),
      steer: z.boolean().optional(),
      references: z.array(ChatReference).max(1000).optional()
    }).refine((params) => params.text !== '' || (params.images?.length ?? 0) > 0, { message: 'a message needs text or an image' }),
    result: Ok
  },
  // Saves a new conversation's first message and returns before starting its agent.
  'conversations.submit': {
    params: ConversationRef.extend({
      ref: z.string().uuid(),
      text: z.string().trim().max(100000),
      images: z.array(AttachmentId).max(MAX_CHAT_IMAGES).optional(),
      references: z.array(ChatReference).max(1000).optional(),
      retry: z.boolean().optional()
    }).refine((params) => params.text !== '' || (params.images?.length ?? 0) > 0, { message: 'a message needs text or an image' }),
    result: Conversation
  },
  // Drops a waiting message (the ref from state.queue), or every one without a ref.
  'conversations.cancelQueued': { params: ConversationRef.extend({ ref: z.string().optional() }), result: Ok },
  // Releases a message a failed turn held (the first without a ref) to go out when the agent is
  // idle; with now, takes it out of the queue and sends it at once, into the running turn if need be.
  'conversations.sendQueued': { params: ConversationRef.extend({ ref: z.string().optional(), now: z.boolean().optional() }), result: Ok },
  // Whether core continues the chat on its own once the usage limit a usageLimit item reports lifts.
  'conversations.setUsageLimitAutoContinue': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300), autoContinue: z.boolean() }),
    result: Ok
  },
  // Continues now, the way core would once the limit lifts. Refused while another try is under way.
  'conversations.retryUsageLimit': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300) }),
    result: Ok
  },
  // Restarts an agent's process after its current turn produced no events or failed, then resends
  // the original user message, only after an explicit click.
  'conversations.retryTurn': {
    params: ConversationRef.extend({ stageId: z.string().uuid(), itemId: z.string().min(1).max(300) }),
    result: Ok
  },
  // Switches one of the stage's options to a value its state item offers. The
  // conversation remembers it for its next start.
  'conversations.setOption': { params: ConversationRef.extend({ option: ChatOption, value: z.string().trim().min(1).max(200), clientBypass: z.boolean().optional() }), result: Ok },
  // Ends the running turn. Cursor's process goes with it; the next message starts another.
  'conversations.interrupt': { params: ConversationRef, result: Ok },
  // Stops one piece of background work, apart from the turn: a tool item marked stoppable.
  'conversations.stopBackground': { params: ConversationRef.extend({ itemId: z.string().min(1).max(200) }), result: Ok },
  // Answers an approval or question item. answers maps a question id to option ids, or labels
  // when the provider supplies none.
  'conversations.respond': {
    params: ConversationRef.extend({
      requestId: z.string().min(1).max(200),
      decision: ChatDecision,
      // One of the approval's choices, which then says what the answer lets through; decision is
      // what it amounts to, for a core that offers none.
      choice: z.string().min(1).max(200).optional(),
      // For a plan carried out: the permission mode to carry it out in, one the stage offers.
      mode: ChatPermissionMode.optional(),
      message: z.string().trim().max(2000).optional(),
      answers: z.record(z.string().max(500), z.array(z.string().max(2000)).max(20)).optional()
    }),
    result: Ok
  },
  // The latest page of chat items; this connection then receives conversations.chatItems and
  // conversations.chatDelta for the conversation until it unwatches.
  'conversations.watchChat': { params: ConversationRef, result: ChatPage },
  'conversations.unwatchChat': { params: ConversationRef, result: Ok },
  'conversations.chatItems': { params: ConversationRef.extend({ before: z.string().uuid() }), result: ChatPage },
  'conversations.stop': { params: ConversationRef, result: Conversation },
  // Lets every chat agent with nothing to do go now rather than after its idle wait, as before an
  // app update; the next message starts each again on the same session.
  'conversations.releaseIdle': { params: z.object({}), result: z.object({ released: z.number().int() }) },
  'conversations.delete': { params: ConversationRef, result: Ok },
  'conversations.messages': { params: ConversationRef, result: z.array(ConversationMessage) },
  'conversations.contextReceipt': { params: z.object({ id: z.string(), stageId: z.string().optional() }), result: ContextReceipt.nullable() },
  'conversations.stages': { params: ConversationRef, result: z.array(ConversationStage) },
  // Messages only: clients match titles and projects themselves. Older cores lack it.
  // Read on every call: the agent works in the project folders themselves, so either it or
  // the user can switch branches at any time. Older cores lack it.
  'conversations.branches': { params: ConversationRef.extend({ includeRepository: z.boolean().optional() }), result: z.array(ProjectHead) },
  // What each project could switch to (see checkSwitchBranch); read from git on every call.
  'conversations.branchOptions': { params: ConversationRef, result: z.array(ProjectBranches) },
  // The same for a project no conversation has yet, for a new one to start on (feature
  // conversation-start-branch).
  'projects.branches': { params: z.object({ ...NodeScope.shape, path: z.string().trim().min(1) }), result: ProjectBranches },
  // Checks out a branch by its full name in one project; a remote one gets a local branch tracking it.
  'conversations.switchBranch': { params: ConversationRef.extend({ project: z.string().min(1), ref: z.string().min(1).max(500) }), result: Conversation },
  // Makes a branch at the project's HEAD and checks it out, uncommitted changes and all.
  'conversations.createBranch': { params: ConversationRef.extend({ project: z.string().min(1), name: z.string().trim().min(1).max(200) }), result: Conversation },
  // Stages every change in one project, commits it, then pushes its current branch.
  'conversations.commitPush': {
    params: ConversationRef.extend({ project: z.string().min(1), message: z.string().trim().min(1).max(10_000) }),
    result: CommitPushResult
  },
  // The two halves of it on their own (feature conversation-commit-steps): committing every
  // change, and pushing the current branch with what it has.
  'conversations.commit': {
    params: ConversationRef.extend({ project: z.string().min(1), message: z.string().trim().min(1).max(10_000) }),
    result: CommitResult
  },
  'conversations.push': { params: ConversationRef.extend({ project: z.string().min(1) }), result: PushResult },
  // Each project's uncommitted changes and the commits since the conversation started.
  'conversations.changes': { params: ConversationRef, result: z.array(FolderChanges) },
  'conversations.diff': { params: ConversationRef.extend({ project: z.string().min(1), file: z.string().min(1), deliveryMatterId: z.string().uuid().optional() }), result: FileDiff },
  'conversations.checkpoints': { params: ConversationRef, result: z.array(TurnCheckpoint) },
  'conversations.diffCheckpoint': { params: ConversationRef.extend({ fromRef: z.string().min(1), toRef: z.string().min(1).optional() }), result: z.object({ diff: z.string() }) },
  'conversations.rollbackCheckpoint': { params: ConversationRef.extend({ checkpointId: z.string().min(1) }), result: z.object({ ok: z.literal(true), checkpoint: TurnCheckpoint }) },
  'conversations.search': { params: z.object({ query: z.string().trim().min(1).max(200) }), result: z.array(ConversationSearchHit) },
  // An upload in chunks; core checks and stores the image on commit.
  'attachments.begin': {
    params: z.object({ size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES) }),
    result: z.object({ uploadId: z.string() })
  },
  'attachments.append': {
    params: z.object({ uploadId: z.string().min(1).max(64), offset: z.number().int().nonnegative(), data: Base64Chunk }),
    result: Ok
  },
  'attachments.commit': { params: z.object({ uploadId: z.string().min(1).max(64) }), result: AttachmentInfo },
  'attachments.stat': { params: NodeScope.extend({ id: AttachmentId }), result: AttachmentInfo },
  'attachments.read': {
    params: NodeScope.extend({
      id: AttachmentId,
      offset: z.number().int().nonnegative(),
      length: z.number().int().min(1).max(ATTACHMENT_CHUNK_BYTES)
    }),
    result: z.object({ data: z.string() })
  },
  // Shells in the app's own terminal panel; their output flows through sessions.*.
  'ports.list': { params: z.object({}), result: PortList },
  'ports.stop': { params: PortRef, result: Ok },
  'terminals.list': { params: NodeScope, result: z.array(Terminal) },
  // colorPrompt: a zsh whose prompt the user never set gets one in colour, with the git branch.
  'terminals.open': { params: NodeScope.extend({ cwd: z.string().optional(), colorPrompt: z.boolean().optional() }), result: Terminal },
  'terminals.close': { params: z.object({ id: z.string().uuid() }), result: Ok },
  // An agent's own terminals, called by Conclave's MCP server for the conversation it serves: run a
  // command in a new tab the user sees, read the end of what it printed, stop it. A conversation
  // reaches only the terminals it opened.
  'terminals.run': {
    params: z.object({ conversationId: z.string().uuid(), command: z.string().trim().min(1).max(4000), cwd: z.string().optional() }),
    result: TerminalRun
  },
  'terminals.read': {
    params: z.object({ conversationId: z.string().uuid(), id: z.string().uuid(), tail: z.number().int().min(200).max(50_000).optional() }),
    result: TerminalOutput
  },
  'terminals.stop': { params: z.object({ conversationId: z.string().uuid(), id: z.string().uuid() }), result: Ok },
  // Commands kept for the terminal panel, oldest first. Saving without an id adds one.
  'terminalCommands.list': { params: z.object({}), result: z.array(TerminalCommand) },
  'terminalCommands.save': { params: TerminalCommandFields.extend({ id: z.string().uuid().optional() }), result: TerminalCommand },
  'terminalCommands.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  // The user's own chat commands, oldest first. Saving without an id adds one.
  'chatCommands.list': { params: z.object({}), result: z.array(SavedChatCommand) },
  'chatCommands.save': { params: ChatCommandFields.extend({ id: z.string().uuid().optional() }), result: SavedChatCommand },
  'chatCommands.delete': { params: z.object({ id: z.string().uuid() }), result: Ok },
  'sessions.attach': {
    params: SessionRef.extend({ fromOffset: z.number().int().nonnegative().optional() }),
    result: z.object({ buffer: z.string(), bufferStart: z.number().int(), endOffset: z.number().int(), exited: z.boolean() })
  },
  'sessions.detach': { params: SessionRef, result: Ok },
  'sessions.write': { params: SessionRef.extend({ data: z.string() }), result: Ok },
  'sessions.resize': {
    params: SessionRef.extend({
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000)
    }),
    result: Ok
  },
  // Project paths any task or conversation has used, most recent first; kept after they are gone.
  'projects.recent': { params: z.object({}), result: z.array(z.string()) },
  // Every worktree Conclave laid out, with what git says of each; sizes come as they are counted.
  'worktrees.list': { params: z.object({}), result: z.array(ManagedWorktree) },
  // Removes each worktree checkCleanWorktree allows, as it stands now; branches stay.
  'worktrees.clean': { params: z.object({ paths: z.array(z.string().min(1)).min(1).max(500) }), result: z.array(WorktreeCleanResult) },
  'projects.forget': { params: z.object({ path: z.string().min(1) }), result: Ok },
  // The project's .conclave/project.json as its checkout has it, or null when it has none.
  'projects.config': { params: z.object({ path: z.string().min(1) }), result: ProjectConfigInfo.nullable() },
  // Trusts the commands the user was shown, by their hash; ones changed since are refused again.
  'projects.trustConfig': { params: z.object({ path: z.string().min(1), hash: z.string().min(1).max(200) }), result: Ok },
  // Writes the project's .conclave/project.json as the user filled it in, its commands allowed as
  // written; with nothing in it, the file goes. Answers with what it now holds. Needs project-config-edit.
  'projects.writeConfig': { params: z.object({ path: z.string().min(1), config: ProjectConfig }), result: ProjectConfigInfo.nullable() },
  // A config to start the form from, read off the project's files (its lockfiles, a setup written
  // for another worktree tool), and what it was read from. Needs project-config-edit.
  'projects.suggestConfig': { params: z.object({ path: z.string().min(1) }), result: z.object({ config: ProjectConfig, from: z.array(z.string()) }) },
  // Files in these project folders whose path ends in `path` (a bare name, or a tail of one),
  // tracked or untracked but not ignored: absolute, the shallowest first, at most 20.
  'projects.findFile': {
    params: z.object({ ...NodeScope.shape, roots: z.array(z.string().min(1)).min(1).max(20), path: z.string().min(1).max(1000) }),
    result: z.array(z.string())
  },
  // Files and folders in these project folders that fuzzily match `query`, tracked or untracked but
  // not ignored, the best first; an empty query gives each project's top level.
  'projects.searchFiles': {
    params: z.object({ ...NodeScope.shape, roots: z.array(z.string().min(1)).min(1).max(20), query: z.string().max(200) }),
    result: z.array(ProjectFileMatch)
  },
  // What older clients call projects.recent / projects.forget.
  'repos.recent': { params: z.object({}), result: z.array(z.string()) },
  'repos.forget': { params: z.object({ path: z.string().min(1) }), result: Ok },
  'usage.list': { params: UsageParams, result: z.array(AgentUsage) },
  'usage.history': { params: UsageFilter, result: UsageHistory },
  'usage.scan': { params: z.object({}), result: UsageScanStatus },
  'usage.forecasts': { params: z.object({}), result: z.array(UsageForecast) },
  'usage.automation': { params: z.object({}), result: UsageAutomationState },
  'usage.configureAutomation': { params: UsageAutomationPolicy, result: UsageAutomationState },
  'usage.retryReset': { params: z.object({ id: z.string().min(1).max(300) }), result: UsageAutomationState },
  // Refetches now instead of waiting for the next poll; core rate-limits repeats.
  'usage.refresh': { params: UsageParams, result: z.array(AgentUsage) },
  // Spends one of the agent's resets where its credits say `usable`: the one `creditId` names, or
  // without one whichever the service picks. Then reads its usage again (usage.changed). The client
  // picks the request id and sends the same one on a retry, so a request that timed out is never
  // spent twice.
  'usage.useResetCredit': {
    params: z.object({ agent: AgentKind, account: AgentAccountId.optional(), requestId: z.string().uuid(), creditId: z.string().min(1).max(200).optional() }),
    result: z.object({ outcome: ResetCreditOutcome })
  },
  'agents.stats': { params: z.object({}), result: z.array(AgentStats) },
  'agents.conversationStats': { params: z.object({}), result: z.array(ConversationStats) },
  'dashboard.stats': { params: DashboardParams, result: DashboardStats },
  // Runs that start on their own once their time comes and their agent has quota again, one per
  // agent at a time, in list order: the open ones, then the recently settled. reorder takes the
  // open ones' ids in their new order; clear drops the settled ones from the list.
  'schedules.list': { params: z.object({}), result: ScheduledRunList },
  // Users schedule conversations. Core schedules quota resumes.
  'schedules.create': { params: z.object({ target: RequestedTarget, notBefore: z.number().nullable() }), result: ScheduledRun },
  'schedules.update': {
    params: z.object({ id: z.string().uuid(), notBefore: z.number().nullable().optional(), text: z.string().trim().max(100000).optional() }),
    result: ScheduledRun
  },
  'schedules.reorder': { params: z.object({ ids: z.array(z.string().uuid()).max(500) }), result: Ok },
  'schedules.cancel': { params: z.object({ id: z.string().uuid() }), result: ScheduledRun },
  // Starts it now, without waiting for its time or its agent's quota.
  'schedules.runNow': { params: z.object({ id: z.string().uuid() }), result: ScheduledRun },
  'schedules.clear': { params: z.object({}), result: Ok },
} as const

export const rpcNotifications = {
  ...workflowNotifications,
  ...savedWorkbenchNotifications,
  ...toolkitNotifications,
  'usage.analyticsChanged': z.object({}),
  'git.changed': z.object({ nodeId: z.string().optional() }),
  'system.awakeChanged': z.object({ status: ComputerAwakeStatus }),
  'system.chatSettingsChanged': z.object({ settings: ChatSettings }),
  // Every installed skills repository (skills.list) after one is installed, updated, rolled back or removed.
  'skills.changed': z.object({ repos: z.array(SkillRepo) }),
  // Every MCP server (mcpServers.list) after one is added, changed or removed.
  'mcpServers.changed': z.object({ servers: z.array(McpServer) }),
  // Retired v19 notification.
  'modelProviders.changed': z.object({ providers: z.array(ModelProvider) }),
  // The accounts (accounts.list) after one is added, signed in, changed, removed or made active.
  'accounts.changed': z.object({ accounts: AgentAccounts }),
  'system.agentCliChanged': z.object({ status: AgentCliStatus, nodeId: z.string().optional() }),
  'system.environmentChanged': z.object({ environment: Environment, nodeId: z.string().optional() }),
  // Entries just added to a stage's wire log; only to connections watching the conversation's.
  'debug.wireEntries': z.object({ conversationId: z.string(), stageId: z.string(), entries: z.array(WireEntry) }),
  // The whole list (schedules.list) whenever a run in it changes.
  'schedules.changed': z.object({ runs: ScheduledRunList }),
  'conversations.changed': z.object({ conversation: Conversation }),
  'conversations.chatCatalogChanged': z.object({ agent: AgentKind, catalog: ChatCatalog, nodeId: z.string().optional() }),
  'conversations.deleted': ConversationRef,
  // Items added or changed, newest revision each; only to connections watching the conversation.
  'conversations.chatReplay': ChatPage.extend({ conversationId: z.string() }),
  'conversations.chatItems': z.object({ conversationId: z.string(), items: ChatItemList }),
  // Text streamed onto an assistant or reasoning item the client already holds. Item ids are
  // unique within a stage only; an older core leaves the stage out.
  'conversations.chatDelta': z.object({ conversationId: z.string(), stageId: z.string().optional(), itemId: z.string(), append: z.string() }),
  'sessions.data': z.object({ sessionId: z.string(), data: z.string(), offset: z.number().int() }),
  'sessions.exit': z.object({ sessionId: z.string(), exitCode: z.number() }),
  'usage.changed': z.object({ usage: AgentUsage }),
  'terminals.changed': z.object({ terminals: z.array(Terminal) }),
  'terminalCommands.changed': z.object({ commands: z.array(TerminalCommand) }),
  'chatCommands.changed': z.object({ commands: z.array(SavedChatCommand) }),
  // Worktrees were cleaned, or their sizes counted: list them again.
  'worktrees.changed': z.object({}),
  'plugins.changed': z.object({ plugins: z.array(PluginInfo) }),
} as const

export type RpcMethod = keyof typeof rpcMethods
export type RpcParams<M extends RpcMethod> = z.input<(typeof rpcMethods)[M]['params']>
export type RpcParsedParams<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]['params']>
export type RpcResult<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]['result']>

export type RpcNotificationName = keyof typeof rpcNotifications
export type RpcNotificationParams<N extends RpcNotificationName> = z.output<
  (typeof rpcNotifications)[N]
>

// Typed views: indexing these with a generic M yields M's own schema, where
// indexing the raw literals widens to the union of every method's schema.
export const rpcSchemas: {
  [M in RpcMethod]: { params: z.ZodType<RpcParsedParams<M>>; result: z.ZodType<RpcResult<M>> }
} = rpcMethods
export const rpcNotificationSchemas: {
  [N in RpcNotificationName]: z.ZodType<RpcNotificationParams<N>>
} = rpcNotifications

export function isRpcMethod(name: string): name is RpcMethod {
  return Object.hasOwn(rpcMethods, name)
}

export function isRpcNotificationName(name: string): name is RpcNotificationName {
  return Object.hasOwn(rpcNotifications, name)
}

export const RPC_ERROR = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  // Domain failures; `data.reason` carries a stable code the UI can localize.
  rejected: -32000
} as const

export const RpcRequest = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number(),
  method: z.string(),
  params: z.unknown().optional()
})

// Order matters: z.unknown() accepts a missing key, so the error shape must be
// tried before the result shape or every error would parse as a result.
export const RpcFrame = z.union([
  RpcRequest,
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.number().nullable(),
    error: z.object({
      code: z.number(),
      message: z.string(),
      data: z.object({ reason: z.string() }).optional()
    })
  }),
  z.object({ jsonrpc: z.literal('2.0'), id: z.number(), result: z.unknown() }),
  z.object({ jsonrpc: z.literal('2.0'), method: z.string(), params: z.unknown() })
])
export type RpcFrame = z.infer<typeof RpcFrame>

// Written by core on startup; clients discover port and token from it.
export const CoreEndpoint = z.object({
  port: z.number().int(),
  token: z.string(),
  pid: z.number().int(),
  protocolVersion: z.number().int(),
  // The core's package version, so an app newer than the core serving its home can replace it.
  // Older cores leave it out, which reads as outdated.
  version: z.string().optional()
})
export type CoreEndpoint = z.infer<typeof CoreEndpoint>

export function coreUrl(endpoint: Pick<CoreEndpoint, 'port' | 'token'>): string {
  const loc = typeof globalThis !== 'undefined' ? (globalThis as { window?: { location?: { protocol?: string; hostname?: string } } }).window?.location : undefined
  if (loc) {
    const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = loc.hostname || '127.0.0.1'
    return `${proto}//${host}:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`
  }
  return `ws://127.0.0.1:${endpoint.port}/?token=${encodeURIComponent(endpoint.token)}`
}
