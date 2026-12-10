import type { InspectorTab } from './components/Inspector'
import type { ChatEdit, InspectorFile } from './inspector-file'
import { mergeCliStatuses } from './agent-cli-state'
import { agentCatalogKey, loadCachedAgentCatalogs, saveCachedAgentCatalog } from './agent-catalog-cache'
import { t } from './i18n'
import {
  accountsSupported, activeAccount, canReuseConversation, DEFAULT_ACCOUNT, usageAccount, RpcError, USAGE_WINDOW_KINDS, connectRpc,
  coreUrl, MAX_CONVERSATION_PROJECTS, spaceIdOf, spaceProjects, WorkbenchSpaceV2, WorkflowSpaceInput, type WorkspaceProject,
  type AgentSmokeTestResult, type AgentAccounts, type AgentCliStatus,
  type AgentKind, type AgentUsage, type ResetCreditOutcome, type RpcConnection, type RpcParams,
  type Terminal, type TerminalCommand, type SavedChatCommand, type SkillRepo, type McpServer,
  type ConversationConfiguration, type ComputerAwakeStatus, type ChatSettings, type ChatCatalog,
  type Environment, type ScheduledRun, type Conversation, type Node, type PeerCliTarget
} from '@conclave/protocol'
import { useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { isMaintenanceTerminal, userTerminals } from './terminal-visibility'

import {
  canSplit, closePane, panesAfterSelect, panesBeside, restorePanes, shownPanes, splitPanesOf, type SplitPanes
} from './conversation-split'
import { receiveChatDelta, receiveChatItems, setChatPage } from './chat-state'
import { fileScopeKey, forgetFileTabs, type FileScope } from './file-tabs'
import { usePreferences } from './preferences'
import { resolveCoreEndpoint } from './core-endpoint'
import { reasonText } from './labels'
import { askProjectTrust } from './project-trust'
import { openUtilityPanel, visibleUtilityPanelOrder, type UtilityPanelKind, type UtilityPanelsOpen } from './utility-panel-order'
import { exclusivePanels } from './side-panels'
import { filterConversationsForSpace } from './workbench-filter'
import { isActivePeerChild, rootPeerParentId } from './peer-child-lines'
import { replaySummaryChanges } from './attention-summaries'
import { DEFAULT_WORKSPACE, isLineTab, workTabKey, type GlobalPage, type WorkspaceTabs, type WorkTab } from './workspace-tabs'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from './composer-drafts'
import { workspaceFeatureSupported } from './workspace-capabilities'
import { boundedUnseen, loadUnseen, saveUnseen } from './line-workspace-storage'

export type ConnectionState = 'waiting-for-core' | 'connecting' | 'connected'
export type Section = GlobalPage | 'terminal'

const initialSpace = WorkbenchSpaceV2.parse({ id: 'default', name: '通用工作台', createdAt: 0, updatedAt: 0 })
export type CoreState = {
  nodes: Node[]
  spaces: WorkbenchSpaceV2[]
  connection: ConnectionState
  rpc: RpcConnection | null
  conversations: Record<string, Conversation>
  unseen: Readonly<Record<string, true>>
  section: Section
  selectedConversationId: string | null
  // The peer child shown inside its parent's Line.
  selectedChildByParent: Record<string, string | null>
  conversationDraft: boolean
  conversationDraftKey: string
  conversationDraftProjects: { paths: readonly string[] } | null
  conversationDraftFrom: { key: string; title: string; configuration: ConversationConfiguration } | null
  conversationDraftTarget: { nodeId: string; agent?: AgentKind } | null
  projectSessionNodeId: string | null
  selectedNodeId: string | null
  connectNodePrompt: boolean
  terminalWorkTabId: string | null
  conversationInspectorOpen: boolean
  conversationInspectorTab: InspectorTab
  conversationPlan: string | null
  gitRevision: number
  inspectorFile: InspectorFile | null
  chatReveal: (ChatEdit & { seq: number }) | null
  awake: ComputerAwakeStatus | null
  chatSettings: ChatSettings | null
  agentCli: Partial<Record<AgentKind, AgentCliStatus>>
  environment: Environment | null
  environmentByNode: Record<string, Environment>
  agentCatalogs: Record<string, ChatCatalog>
  agentCatalogStates: Record<string, 'loading' | 'ready' | 'unavailable'>
  agentCliByNode: Record<string, Partial<Record<AgentKind, AgentCliStatus>>>
  settingsAgentNodeId: string
  settingsOpen: boolean
  settingsSection: string | null
  schedules: ScheduledRun[]
  schedulesError: boolean
  error: string | null
  usage: Partial<Record<AgentKind, AgentUsage>> | null
  accountUsage: AgentUsage[]
  remoteUsageByNode: Record<string, Partial<Record<AgentKind, AgentUsage>> | null>
  remoteAccountUsageByNode: Record<string, AgentUsage[]>
  accounts: AgentAccounts | null
  usageCardAgent: AgentKind | null
  terminals: Terminal[]
  terminalPanelOpen: boolean
  terminalMaximized: boolean
  portsPanelOpen: boolean
  portsMaximized: boolean
  filesPanelOpen: boolean
  filesMaximized: boolean
  filesFolders: { scope: FileScope; context: string } | null
  fileQuickOpen: boolean
  workspaceCommand: boolean
  utilityPanelOrder: UtilityPanelKind[]
  activeTerminalId: string | null
  terminalCommands: TerminalCommand[]
  chatCommands: SavedChatCommand[]
  skillRepos: SkillRepo[]
  mcpServers: McpServer[]
}

export const useCore = create<CoreState>()(() => ({
  connection: 'connecting',
  rpc: null,
  conversations: {},
  unseen: loadUnseen(),
  section: 'conversations',
  selectedConversationId: null,
  selectedChildByParent: {},
  conversationDraft: false,
  conversationDraftKey: 'blank',
  conversationDraftProjects: null,
  conversationDraftFrom: null,
  conversationDraftTarget: null,
  projectSessionNodeId: null,
  selectedNodeId: null,
  connectNodePrompt: false,
  terminalWorkTabId: null,
  conversationInspectorOpen: false,
  conversationInspectorTab: 'changes',
  conversationPlan: null,
  gitRevision: 0,
  inspectorFile: null,
  chatReveal: null,
  awake: null,
  chatSettings: null,
  agentCli: {},
  environment: null,
  environmentByNode: {},
  agentCatalogs: loadCachedAgentCatalogs(),
  agentCatalogStates: {},
  agentCliByNode: {},
  settingsAgentNodeId: 'local',
  settingsOpen: false,
  settingsSection: null,
  schedules: [],
  schedulesError: false,
  error: null,
  usage: null,
  accountUsage: [],
  remoteUsageByNode: {},
  remoteAccountUsageByNode: {},
  accounts: null,
  usageCardAgent: null,
  terminals: [],
  terminalPanelOpen: false,
  terminalMaximized: false,
  portsPanelOpen: false,
  portsMaximized: false,
  filesPanelOpen: false,
  filesMaximized: false,
  filesFolders: null,
  fileQuickOpen: false,
  workspaceCommand: false,
  utilityPanelOrder: [],
  activeTerminalId: null,
  terminalCommands: [],
  chatCommands: [],
  skillRepos: [],
  mcpServers: [],
  nodes: [],
  spaces: [initialSpace]
}))

useCore.subscribe((next, previous) => {
  if (next.unseen !== previous.unseen) saveUnseen(next.unseen)
  const patch = exclusivePanels(next, previous)
  if (patch) useCore.setState(patch)
})

function workspaceOf(spaceId = usePreferences.getState().activeSpaceId): WorkspaceTabs {
  return usePreferences.getState().workspaceTabs[spaceId] ?? DEFAULT_WORKSPACE
}

function updateWorkspace(update: (layout: WorkspaceTabs) => WorkspaceTabs, spaceId = usePreferences.getState().activeSpaceId): void {
  usePreferences.setState(p => ({ workspaceTabs: { ...p.workspaceTabs, [spaceId]: update(workspaceOf(spaceId)) } }))
}

function rememberWorkTab(tab: WorkTab, companions: WorkTab[] = [], activate = true): void {
  const key = workTabKey(tab)
  const layout = workspaceOf()
  const existing = new Set(layout.tabs.map(workTabKey))
  const added = [...companions, tab].filter(each => !existing.has(workTabKey(each)))
  if (!added.length && (!activate || layout.active === key)) return
  updateWorkspace(current => ({
    ...current, active: activate ? key : current.active, tabs: [...current.tabs, ...added]
  }))
}

const clearSelection = { selectedConversationId: null, conversationDraft: false, terminalWorkTabId: null, inspectorFile: null }

function showGlobalPage(page: GlobalPage, patch: Partial<CoreState> = {}): void {
  useCore.setState({ ...clearSelection, section: page, settingsOpen: false, ...patch })
}

export function setSection(section: Section): void {
  const state = useCore.getState()
  if (section === 'conversations') {
    if (state.selectedConversationId || state.conversationDraft) {
      useCore.setState({ section, settingsOpen: false })
      return
    }
    const spaceId = activeSpaceSnapshot().space.id
    const available = Object.values(state.conversations).filter(chat =>
      splitPartner(chat, spaceId) && chat.deletion?.state !== 'running')
    const leftPane = savedPanes()?.[0]
    const first = available.find(chat => chat.id === leftPane)
      ?? available.sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (first) selectConversation(first.id)
    else openNewConversationDraft()
    return
  }
  if (section !== 'terminal') useCore.setState({ section, settingsOpen: false, terminalWorkTabId: null })
}

export function showInspectorFile(kind: InspectorFile['kind'], id: string, project: string, file: string, edit: ChatEdit | null = null): void {
  useCore.setState((s) => ({
    ...openConversationInspector(s), conversationInspectorTab: 'changes',
    inspectorFile: { kind, id, project, file, revision: (s.inspectorFile?.revision ?? 0) + 1, edit }
  }))
}
export function revealChatEdit(edit: ChatEdit): void {
  useCore.setState((s) => ({ chatReveal: { ...edit, seq: (s.chatReveal?.seq ?? 0) + 1 } }))
}

export function clearInspectorFile(): void {
  useCore.setState({ inspectorFile: null })
}

export async function loadConversation(id: string): Promise<void> {
  const conversation = await perform((rpc) => rpc.call('conversations.get', { id }))
  if (conversation) useCore.setState((s) => ({ conversations: { ...s.conversations, [conversation.id]: conversation } }))
}

export async function setConversationPeerCli(id: string, enabled: boolean, targets?: readonly PeerCliTarget[] | null): Promise<boolean> {
  const params = { id, enabled, ...(targets !== undefined ? { targets: targets ? [...targets] : null } : {}) }
  const updated = await perform(rpc => rpc.call('conversations.setPeerCli', params))
  if (!updated) return false
  const peerCliTargets = updated.peerCliTargets !== undefined ? updated.peerCliTargets : params.targets
  useCore.setState(s => {
    const current = s.conversations[id]
    if (!current) return s
    const conversation = {
      ...current, peerCliEnabled: updated.peerCliEnabled ?? enabled,
      ...(peerCliTargets !== undefined ? { peerCliTargets } : {})
    }
    return { conversations: { ...s.conversations, [id]: conversation } }
  })
  return true
}

function openConversationInspector(s: CoreState): Partial<CoreState> {
  const parentId = s.selectedConversationId
  return {
    conversationInspectorOpen: true,
    ...(parentId && s.selectedChildByParent[parentId]
      ? { selectedChildByParent: { ...s.selectedChildByParent, [parentId]: null } } : {})
  }
}

export function setConversationInspectorOpen(open: boolean): void {
  useCore.setState(s => open ? openConversationInspector(s) : { conversationInspectorOpen: false })
}

export function setConversationInspectorTab(tab: InspectorTab): void {
  useCore.setState({ conversationInspectorTab: tab })
}

export function showConversationChanges(): void {
  useCore.setState(s => ({ ...openConversationInspector(s), conversationInspectorTab: 'changes', inspectorFile: null }))
}

// One of the conversation's plans by item key, or null for its newest.
export function showConversationPlan(key: string | null): void {
  useCore.setState(s => ({ ...openConversationInspector(s), conversationInspectorTab: 'plan', conversationPlan: key }))
}

type UtilityPanelState = Pick<CoreState, 'utilityPanelOrder' | 'terminalPanelOpen' | 'portsPanelOpen' | 'filesPanelOpen' | 'terminalMaximized' | 'portsMaximized' | 'filesMaximized'>

function utilityPanels(s: CoreState, order: UtilityPanelKind[], keepMaximized: boolean): UtilityPanelState {
  const open = (panel: UtilityPanelKind) => order.includes(panel)
  return {
    utilityPanelOrder: order,
    terminalPanelOpen: open('terminal'),
    portsPanelOpen: open('ports'),
    filesPanelOpen: open('files'),
    terminalMaximized: keepMaximized && s.terminalMaximized && open('terminal'),
    portsMaximized: keepMaximized && s.portsMaximized && open('ports'),
    filesMaximized: keepMaximized && s.filesMaximized && open('files')
  }
}

function openPanels(s: CoreState): UtilityPanelsOpen {
  return { terminal: s.terminalPanelOpen, ports: s.portsPanelOpen, files: s.filesPanelOpen }
}

function shownUtilityPanel(s: CoreState, panel: UtilityPanelKind): Partial<UtilityPanelState> {
  if (openPanels(s)[panel]) return {}
  return utilityPanels(s, openUtilityPanel(s.utilityPanelOrder, openPanels(s), panel), false)
}

function hiddenUtilityPanel(s: CoreState, panel: UtilityPanelKind): UtilityPanelState {
  return utilityPanels(s, visibleUtilityPanelOrder(s.utilityPanelOrder, openPanels(s)).filter((each) => each !== panel), true)
}

function contextFolder(s: CoreState): string | undefined {
  return filesContext(s).scope?.roots[0]
}

// Keeps the tab the user was on while it exists, else the newest one.
function activeAmong(id: string | null, terminals: readonly Terminal[]): string | null {
  return terminals.some((terminal) => terminal.id === id) ? id : terminals.at(-1)?.id ?? null
}

export function useUserTerminals(): Terminal[] {
  return useCore(useShallow(userTerminals))
}

function withTerminalCatalog(s: CoreState, terminals: Terminal[]) {
  const tabs = userTerminals({ ...s, terminals })
  return {
    terminals, activeTerminalId: activeAmong(s.activeTerminalId, tabs),
    ...(tabs.length === 0 && s.terminalPanelOpen ? hiddenUtilityPanel(s, 'terminal') : {})
  }
}

function pruneTerminalWorkTabs(existing: readonly Terminal[]) {
  for (const tab of workspaceOf().tabs) {
    if (tab.kind === 'terminal' && !existing.some(terminal => terminal.id === tab.id)) closeWorkTab(workTabKey(tab))
  }
}

let terminalCatalogRevision = 0

export async function openTerminal(cwd?: string, nodeId?: string, inDock = true): Promise<Terminal | null> {
  const terminalNode = nodeId ?? currentRemoteNode()
  const spaceId = activeSpaceSnapshot().space.id
  const colorPrompt = useCore.getState().rpc?.features.includes('terminal-color-prompt') ? { colorPrompt: usePreferences.getState().colorPrompt } : {}
  const terminal = await perform((rpc) => rpc.call('terminals.open', {
    cwd: cwd ?? (!terminalNode || terminalNode === 'local' ? contextFolder(useCore.getState()) : undefined),
    ...colorPrompt,
    ...(rpc.features.includes('core-node-federation') ? { nodeId: terminalNode, spaceId } : {})
  }))
  if (terminal && activeSpaceSnapshot().space.id === spaceId) {
    ++terminalCatalogRevision
    useCore.setState((s) => ({
      terminals: s.terminals.some((each) => each.id === terminal.id) ? s.terminals : [...s.terminals, terminal],
      ...(inDock ? { activeTerminalId: terminal.id, ...shownUtilityPanel(s, 'terminal') } : {})
    }))
  }
  return terminal
}

export async function openTerminalTab(nodeId: string, cwd?: string): Promise<void> {
  const spaceId = usePreferences.getState().activeSpaceId
  const layout = workspaceOf(spaceId)
  const terminal = await openTerminal(cwd, nodeId, false)
  if (!terminal || usePreferences.getState().activeSpaceId !== spaceId) return
  if (workspaceOf() === layout && !useCore.getState().settingsOpen) resumeTerminalTab(terminal.id)
  else rememberWorkTab({ kind: 'terminal', id: terminal.id }, [], false)
}

export function resumeTerminalTab(id: string): void {
  const s = useCore.getState()
  if (!userTerminals(s).some(terminal => terminal.id === id)) return
  rememberWorkTab({ kind: 'terminal', id })
  useCore.setState({ ...clearSelection, terminalWorkTabId: id, section: 'terminal', settingsOpen: false, ...hiddenUtilityPanel(s, 'terminal') })
}

function currentRemoteNode(): string | undefined {
  const s = useCore.getState()
  return s.section === 'conversations' && s.selectedConversationId ? s.conversations[s.selectedConversationId]?.nodeId : undefined
}

function visibleTerminals(terminals: Terminal[], spaceId = activeSpaceSnapshot().space.id): Terminal[] {
  return terminals.filter(terminal => !terminal.spaceId || terminal.spaceId === spaceId)
}

function agentNodeScope(rpc: RpcConnection, nodeId: string) {
  if (nodeId === 'local') return {}
  // An older primary may ignore nodeId and run a mutating RPC locally instead.
  if (!rpc.features.includes('node-agent-cli-maintenance')) throw new Error(t('InstalledAgentsSettings.nodeUnavailable'))
  return { nodeId, spaceId: activeSpaceSnapshot().space.id }
}

function receiveCliStatuses(nodeId: string, statuses: readonly AgentCliStatus[], terminal?: Terminal | null) {
  useCore.setState(s => {
    const current = nodeId === 'local' ? s.agentCli : s.agentCliByNode[nodeId] ?? {}
    const next = mergeCliStatuses(current, statuses)
    const statusState = { agentCliByNode: { ...s.agentCliByNode, [nodeId]: next }, agentCli: nodeId === 'local' ? next : s.agentCli }
    const terminals = terminal && !s.terminals.some(each => each.id === terminal.id) ? visibleTerminals([...s.terminals, terminal]) : s.terminals
    const active = terminals.find(each => each.id === s.activeTerminalId)
    return {
      ...statusState, terminals,
      ...(active && isMaintenanceTerminal(active, statusState.agentCli, statusState.agentCliByNode)
        ? withTerminalCatalog({ ...s, ...statusState }, terminals) : {})
    }
  })
  const s = useCore.getState()
  for (const tab of workspaceOf().tabs) {
    if (tab.kind !== 'terminal') continue
    const row = s.terminals.find(each => each.id === tab.id)
    if (row && isMaintenanceTerminal(row, s.agentCli, s.agentCliByNode)) closeWorkTab(workTabKey(tab))
  }
}

export function receiveEnvironment(environment: Environment, nodeId = 'local') {
  useCore.setState(s => {
    const current = s.environmentByNode[nodeId]
    if (current && current.checkedAt > environment.checkedAt) return s
    return {
      environmentByNode: { ...s.environmentByNode, [nodeId]: environment },
      ...(nodeId === 'local' ? { environment } : {})
    }
  })
}

export function agentCatalogScope(agent: AgentKind, accounts: AgentAccounts | null, environment: Environment | null): string {
  const accountId = activeAccount(accounts, agent)
  const entry = accounts?.accounts.find((item) => item.agent === agent && item.id === accountId)
  const check = environment?.checks.find((item) => item.tool === agent)
  const signedIn = entry ? entry.signedIn : (accountId === DEFAULT_ACCOUNT && Boolean(check?.signedIn))
  return `${accountId}:${signedIn ? '1' : '0'}:${check?.version ?? ''}:${check?.path ?? ''}`
}

export function agentCatalogStateKey(state: CoreState, nodeId: string, agent: AgentKind): string {
  const scope = nodeId === 'local' ? agentCatalogScope(agent, state.accounts, state.environment)
    : agentCatalogScope(agent, null, state.environmentByNode[nodeId] ?? null)
  return `${agentCatalogKey(nodeId, agent)}:${scope}`
}

const catalogRequests = new Map<string, { key: string; rpc: RpcConnection; spaceId: string; refresh: boolean }>()

function storeAgentCatalog(nodeId: string, agent: AgentKind, catalog: ChatCatalog, stateKey: string): void {
  saveCachedAgentCatalog(nodeId, agent, catalog)
  useCore.setState(s => ({
    agentCatalogs: { ...s.agentCatalogs, [agentCatalogKey(nodeId, agent)]: catalog },
    agentCatalogStates: { ...s.agentCatalogStates, [stateKey]: 'ready' }
  }))
}

export function receiveAgentCatalog(agent: AgentKind, catalog: ChatCatalog, nodeId = 'local'): void {
  const key = agentCatalogKey(nodeId, agent)
  // A push can arrive before older replies for this node and agent.
  for (const [scope, request] of catalogRequests) if (request.key === key) catalogRequests.delete(scope)
  storeAgentCatalog(nodeId, agent, catalog, agentCatalogStateKey(useCore.getState(), nodeId, agent))
}

export function requestAgentCatalog(agent: AgentKind, nodeId: string, spaceId: string, refresh = false): void {
  const state = useCore.getState()
  const { rpc } = state
  if (!rpc) return
  const key = agentCatalogKey(nodeId, agent)
  const stateKey = agentCatalogStateKey(state, nodeId, agent)
  const pending = catalogRequests.get(stateKey)
  if (pending?.rpc === rpc && pending.spaceId === spaceId && (!refresh || pending.refresh)) return
  const request = { key, rpc, spaceId, refresh }
  catalogRequests.set(stateKey, request)
  useCore.setState(s => ({ agentCatalogStates: { ...s.agentCatalogStates, [stateKey]: 'loading' } }))
  const settle = (catalog: ChatCatalog | null) => {
    if (catalogRequests.get(stateKey) !== request) return
    catalogRequests.delete(stateKey)
    const current = useCore.getState()
    if (current.rpc !== rpc) return
    if (catalog) {
      // A previous scope may fill a cold picker while its replacement still loads.
      if (!current.agentCatalogs[key] || agentCatalogStateKey(current, nodeId, agent) === stateKey) {
        storeAgentCatalog(nodeId, agent, catalog, stateKey)
      }
    } else useCore.setState(s => ({ agentCatalogStates: { ...s.agentCatalogStates, [stateKey]: 'unavailable' } }))
  }
  void rpc.call('conversations.chatCatalog', {
    agent, ...(nodeId === 'local' ? {} : { nodeId, spaceId }), ...(refresh ? { refresh: true } : {})
  }).then(settle, () => settle(null))
}

export async function refreshAgentCli(agent?: AgentKind, refresh = false, nodeId = 'local'): Promise<void> {
  const statuses = await perform((rpc) => rpc.call('system.agentCliStatus', { agent, refresh, ...agentNodeScope(rpc, nodeId) }))
  if (statuses) receiveCliStatuses(nodeId, statuses)
}

export async function upgradeAgentCli(agent: AgentKind, nodeId = 'local'): Promise<void> {
  const result = await perform((rpc) => rpc.call('system.upgradeAgentCli', { agent, ...agentNodeScope(rpc, nodeId) }))
  if (result) receiveCliStatuses(nodeId, [result.status], result.terminal)
}

export async function upgradeAllAgentClis(agents?: AgentKind[], nodeId = 'local'): Promise<void> {
  await perform((rpc) => rpc.call('system.upgradeAllAgentClis', { agents, ...agentNodeScope(rpc, nodeId) }))
}

export async function cancelAgentCliUpgrade(agent: AgentKind, nodeId = 'local'): Promise<void> {
  const status = await perform((rpc) => rpc.call('system.cancelAgentCliUpgrade', { agent, ...agentNodeScope(rpc, nodeId) }))
  if (status) receiveCliStatuses(nodeId, [status])
}

export async function installAgentCli(agent: AgentKind, nodeId = 'local'): Promise<Terminal | null> {
  const terminal = await perform((rpc) => rpc.call('system.installAgentCli', { agent, ...agentNodeScope(rpc, nodeId) }))
  if (terminal && (!terminal.spaceId || terminal.spaceId === activeSpaceSnapshot().space.id)) {
    useCore.setState((s) => ({
      terminals: s.terminals.some((each) => each.id === terminal.id) ? s.terminals : [...s.terminals, terminal],
      activeTerminalId: terminal.id,
      ...shownUtilityPanel(s, 'terminal')
    }))
  }
  return terminal
}

// The list updates when core says so, through terminals.changed.
export function closeTerminal(id: string): void {
  void perform((rpc) => rpc.call('terminals.close', { id }))
}

export function selectTerminal(id: string): void {
  if (userTerminals(useCore.getState()).some(terminal => terminal.id === id)) useCore.setState({ activeTerminalId: id })
}

// Brings up the panel on one terminal, as an agent's tool card does for the command it started.
export function showTerminal(id: string): void {
  useCore.setState(s => userTerminals(s).some(terminal => terminal.id === id) ? { activeTerminalId: id, ...shownUtilityPanel(s, 'terminal') } : s)
}

// Opening the panel with nothing in it starts a shell right away.
export async function toggleTerminalPanel(): Promise<void> {
  const state = useCore.getState()
  const { terminalPanelOpen, section, settingsOpen, terminalWorkTabId, activeTerminalId } = state
  const terminals = userTerminals(state)
  const open = !terminalPanelOpen
  if (open && section === 'terminal' && !settingsOpen && terminalWorkTabId) {
    const other = activeAmong(activeTerminalId, terminals.filter(row => row.id !== terminalWorkTabId))
    if (other) showTerminal(other)
    else document.querySelector<HTMLElement>('.workspace-terminal .xterm-helper-textarea')?.focus()
    return
  }
  useCore.setState((s) => (open ? shownUtilityPanel(s, 'terminal') : hiddenUtilityPanel(s, 'terminal')))
  if (open && terminals.length === 0) await openTerminal()
}

export function togglePortsPanel(): void {
  useCore.setState((s) => (s.portsPanelOpen ? hiddenUtilityPanel(s, 'ports') : shownUtilityPanel(s, 'ports')))
}

export function setPortsMaximized(maximized: boolean): void {
  useCore.setState({ portsMaximized: maximized, ...(maximized ? { terminalMaximized: false, filesMaximized: false } : {}) })
}

// The list updates when core says so, through terminalCommands.changed.
export function saveTerminalCommand(params: RpcParams<'terminalCommands.save'>): Promise<TerminalCommand | null> {
  return perform((rpc) => rpc.call('terminalCommands.save', params))
}

export function deleteTerminalCommand(id: string): void {
  void perform((rpc) => rpc.call('terminalCommands.delete', { id }))
}

// The list updates when core says so, through chatCommands.changed.
export function saveChatCommand(params: RpcParams<'chatCommands.save'>): Promise<SavedChatCommand | null> {
  return perform((rpc) => rpc.call('chatCommands.save', params))
}

export function deleteChatCommand(id: string): void {
  void perform((rpc) => rpc.call('chatCommands.delete', { id }))
}

export function setTerminalMaximized(maximized: boolean): void {
  useCore.setState({ terminalMaximized: maximized, ...(maximized ? { portsMaximized: false, filesMaximized: false } : {}) })
}

export function setFilesMaximized(maximized: boolean): void {
  useCore.setState({ filesMaximized: maximized, ...(maximized ? { terminalMaximized: false, portsMaximized: false } : {}) })
}

export function toggleFilesPanel(): void {
  useCore.setState((s) => (s.filesPanelOpen ? hiddenUtilityPanel(s, 'files') : shownUtilityPanel(s, 'files')))
}

export function filesContext(s: CoreState): { key: string; scope: FileScope | null } {
  if (s.settingsOpen) return { key: 'settings', scope: null }
  if (s.section === 'terminal') return { key: `terminal:${s.terminalWorkTabId ?? ''}`, scope: null }
  if (s.section === 'conversations') {
    const conversation = s.selectedConversationId ? s.conversations[s.selectedConversationId] : undefined
    return { key: `conversation:${s.selectedConversationId ?? ''}`, scope: conversation && !conversation.nodeId ? { conversationId: conversation.id, roots: conversation.projectPaths } : null }
  }
  return { key: s.section, scope: null }
}

// The folders the files panel shows: the ones the user picked while they look at the same thing,
// else those of what they look at.
export function filesScope(s: CoreState): FileScope | null {
  const context = filesContext(s)
  return s.filesFolders?.context === context.key ? s.filesFolders.scope : context.scope
}

// A scope as two plain values, so components re-render only when it changes.
function useScope(select: (s: CoreState) => FileScope | null): FileScope | null {
  const conversationId = useCore((s) => select(s)?.conversationId ?? null)
  const roots = useCore((s) => select(s)?.roots.join('\0') ?? null)
  return useMemo(() => roots === null ? null : { conversationId, roots: roots ? roots.split('\0') : [] }, [conversationId, roots])
}

export function useFilesScope(): FileScope | null {
  return useScope(filesScope)
}

export function useFilesContextScope(): FileScope | null {
  return useScope((s) => filesContext(s).scope)
}

export function setFileQuickOpen(open: boolean, workspaceCommand = false): void {
  useCore.setState({ fileQuickOpen: open, workspaceCommand })
}

// Opens the files panel, on `scope` when given (null: follow what the user looks at).
export function showFilesPanel(scope?: FileScope | null): void {
  useCore.setState((s) => {
    const context = filesContext(s)
    const follows = scope === undefined ? {} : {
      filesFolders: scope && (!context.scope || fileScopeKey(scope) !== fileScopeKey(context.scope)) ? { scope, context: context.key } : null
    }
    return { ...follows, ...shownUtilityPanel(s, 'files') }
  })
}

export function markAllConversationsRead(ids?: readonly string[]): void {
  useCore.setState(s => {
    if (!ids) return Object.keys(s.unseen).length > 0 ? { unseen: {} } : s
    if (!ids.some(id => Object.hasOwn(s.unseen, id))) return s
    const unseen = { ...s.unseen }
    for (const id of ids) delete unseen[id]
    return { unseen }
  })
}

export function selectConversation(id: string | null, preserveSplit = false): void {
  const s = useCore.getState()
  const root = id ? rootPeerParentId(id, s.conversations) : null
  // A peer child opens inside its parent, wherever the request came from.
  if (id && root && openEmbeddedChild(root, id)) return
  const conversation = id ? s.conversations[id] : null
  const spaceId = activeSpaceSnapshot().space.id
  if (conversation && (conversation.workflowManaged || spaceIdOf(conversation) !== spaceId)) return
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  if (!preserveSplit) setSplitPanes(panesAfterSelect(savedPanes(), current, id))
  if (id) {
    const partner = shownPanes(savedPanes(), id)?.find(each => each !== id)
    const companion: WorkTab[] = partner && splitPartner(s.conversations[partner], spaceId)
      ? [{ kind: 'conversation', id: partner }] : []
    rememberWorkTab({ kind: 'conversation', id }, companion)
  }
  else if (workspaceOf().active) updateWorkspace(layout => ({ ...layout, active: null }))
  useCore.setState((s) => {
    const { [id ?? '']: _seen, ...unseen } = s.unseen
    return {
      ...clearSelection, selectedConversationId: id, section: 'conversations',
      inspectorFile: s.section === 'conversations' && s.selectedConversationId === id ? s.inspectorFile : null,
      settingsOpen: false, unseen: _seen ? unseen : s.unseen
    }
  })
}

// Shows a peer child while keeping its parent as the active Line.
export function openEmbeddedChild(parentId: string, childId: string | null): boolean {
  const s = useCore.getState()
  const spaceId = activeSpaceSnapshot().space.id
  const parent = s.conversations[parentId]
  if (!parent || parent.workflowManaged || spaceIdOf(parent) !== spaceId) return false
  const child = childId ? s.conversations[childId] : undefined
  const validChildId = child && isActivePeerChild(child, parentId, s.conversations) ? child.id : null
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  if (current !== parentId) {
    setSplitPanes(panesAfterSelect(savedPanes(), current, parentId))
    const partner = shownPanes(savedPanes(), parentId)?.find(each => each !== parentId)
    const companion: WorkTab[] = partner && splitPartner(s.conversations[partner], spaceId)
      ? [{ kind: 'conversation', id: partner }] : []
    rememberWorkTab({ kind: 'conversation', id: parentId }, companion)
  }
  useCore.setState((state) => {
    const unseen = { ...state.unseen }
    delete unseen[parentId]
    if (validChildId) delete unseen[validChildId]
    const cleared = Object.keys(unseen).length !== Object.keys(state.unseen).length
    return {
      ...clearSelection, selectedConversationId: parentId, section: 'conversations', settingsOpen: false,
      inspectorFile: state.section === 'conversations' && state.selectedConversationId === parentId ? state.inspectorFile : null,
      conversationInspectorOpen: validChildId ? false : state.conversationInspectorOpen,
      selectedChildByParent: { ...state.selectedChildByParent, [parentId]: validChildId },
      unseen: cleared ? unseen : state.unseen
    }
  })
  return true
}

// Switches children without changing the active Line or split panes.
export function setSelectedChild(parentId: string, childId: string | null): void {
  useCore.setState((state) => {
    if (!state.conversations[parentId]) return state
    const child = childId ? state.conversations[childId] : undefined
    const validChildId = child && isActivePeerChild(child, parentId, state.conversations) ? child.id : null
    const current = state.selectedChildByParent[parentId] ?? null
    const seen = validChildId != null && Object.hasOwn(state.unseen, validChildId)
    if (current === validChildId && !seen && !(validChildId && state.conversationInspectorOpen)) return state
    const selectedChildByParent = { ...state.selectedChildByParent, [parentId]: validChildId }
    const selection = { selectedChildByParent, conversationInspectorOpen: validChildId ? false : state.conversationInspectorOpen }
    if (!seen) return selection
    const unseen = { ...state.unseen }
    delete unseen[validChildId]
    return { ...selection, unseen }
  })
}

function savedPanes(): SplitPanes | null {
  return splitPanesOf(usePreferences.getState().splitPanes)
}

function setSplitPanes(panes: SplitPanes | null): void {
  const saved = usePreferences.getState().splitPanes
  if (panes ? saved[0] !== panes[0] || saved[1] !== panes[1] : saved.length > 0) usePreferences.setState({ splitPanes: panes ? [...panes] : [] })
}

// The two conversations side by side while one of them is in front; otherwise null.
export function useSplitPanes(): SplitPanes | null {
  const saved = usePreferences((p) => p.splitPanes)
  const current = useCore((s) => (s.section === 'conversations' ? s.selectedConversationId : null))
  const { space } = useActiveSpace()
  const exists = useCore((s) => saved.every(id => splitPartner(s.conversations[id], space.id)))
  const panes = useMemo(() => splitPanesOf(saved), [saved])
  return exists ? shownPanes(panes, current) : null
}

function splitPartner(conversation: Conversation | undefined, spaceId: string): boolean {
  return Boolean(conversation && spaceIdOf(conversation) === spaceId && canSplit(conversation))
}

function visiblePanes(s: CoreState): SplitPanes | null {
  const panes = s.section === 'conversations' ? shownPanes(savedPanes(), s.selectedConversationId) : null
  return panes?.every(id => splitPartner(s.conversations[id], activeSpaceSnapshot().space.id)) ? panes : null
}

// Opens a conversation beside the one in front, which stays where it is; the new one comes forward.
export function openBeside(id: string): void {
  const s = useCore.getState()
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  const spaceId = activeSpaceSnapshot().space.id
  if (!current || !splitPartner(s.conversations[id], spaceId) || !splitPartner(s.conversations[current], spaceId)) return
  const panes = panesBeside(savedPanes(), current, id)
  if (!panes) return
  setSplitPanes(panes)
  selectConversation(id)
}

// Closing one column leaves the other on its own, remembered for ⌘\ to bring the pair back.
export function closeSplitPane(id: string): void {
  const panes = visiblePanes(useCore.getState())
  if (!panes) return
  usePreferences.setState({ splitPanes: [], splitLast: [...panes] })
  selectConversation(closePane(panes, id))
}

// ⌘\: two side by side become the one in front; one becomes a pair again with its last partner.
export function toggleSplit(): void {
  const s = useCore.getState()
  const panes = visiblePanes(s)
  const current = s.section === 'conversations' ? s.selectedConversationId : null
  if (panes && current) {
    closeSplitPane(panes[0] === current ? panes[1] : panes[0])
    return
  }
  const spaceId = activeSpaceSnapshot().space.id
  if (!current || !splitPartner(s.conversations[current], spaceId)) return
  const scoped = filterConversationsForSpace(s.conversations, spaceId)
  const restored = restorePanes(current, usePreferences.getState().splitLast, scoped)
  if (restored) {
    setSplitPanes(restored)
    updateWorkspace(layout => ({
      ...layout, tabs: [...layout.tabs, ...restored.filter(id => !layout.tabs.some(tab => tab.kind === 'conversation' && tab.id === id))
        .map((id): WorkTab => ({ kind: 'conversation', id }))]
    }))
  }
}

// ⌘1 / ⌘2: the column to bring to the front, its input taking the keyboard.
export function focusSplitPane(index: 0 | 1): boolean {
  const panes = visiblePanes(useCore.getState())
  if (!panes) return false
  selectConversation(panes[index])
  focusPaneInput(index)
  return true
}

export function focusPaneInput(index: 0 | 1): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-split-pane="${index + 1}"] .chat-dock-composer .chat-input`)?.focus())
}

function finishedUnseen(s: CoreState, previous: Conversation | undefined, next: Conversation): boolean {
  if (!canReuseConversation(next) || next.archivedAt != null || next.deletion?.state === 'running' || next.delegation?.open) return false
  const working = previous?.chat?.turn === 'running' || previous?.chat?.turn === 'awaiting'
  const parentId = s.selectedConversationId
  const looking = s.section === 'conversations' && !s.settingsOpen && parentId &&
    (parentId === next.id || (!s.conversationInspectorOpen && s.selectedChildByParent[parentId] === next.id))
  return working && next.chat?.turn !== 'running' && next.chat?.turn !== 'awaiting' && !looking
}

function selectedSpace(spaces: WorkbenchSpaceV2[], id: string) {
  return spaces.find(space => space.id === id) ?? spaces.find(space => space.id === 'default') ?? spaces[0] ?? initialSpace
}

export function activeSpaceSnapshot() {
  return { space: selectedSpace(useCore.getState().spaces, usePreferences.getState().activeSpaceId) }
}

export function useActiveSpace() {
  const activeId = usePreferences(s => s.activeSpaceId)
  const spaces = useCore(s => s.spaces)
  return { space: selectedSpace(spaces, activeId) }
}

let loadSequence = 0

export async function refreshSpace() {
  const { rpc } = useCore.getState()
  if (!rpc) return
  const sequence = ++loadSequence
  const spaceId = activeSpaceSnapshot().space.id
  const terminalRevision = terminalCatalogRevision
  try {
    const [nodes, terminalRows] = await Promise.all([
      rpc.call('nodes.list', { spaceId }),
      rpc.features.includes('core-node-federation') ? rpc.call('terminals.list', { spaceId }).catch(() => null) : null
    ])
    if (sequence !== loadSequence || rpc !== useCore.getState().rpc || activeSpaceSnapshot().space.id !== spaceId) return
    const terminals = terminalRevision === terminalCatalogRevision ? terminalRows : null
    useCore.setState(s => ({
      nodes,
      // A restarted peer can publish fresh status revisions lower than those cached before disconnect.
      agentCliByNode: Object.fromEntries(Object.entries(s.agentCliByNode).filter(([id]) => id === 'local' || nodes.some(next => next.id === id && next.status === 'online'))),
      ...(terminals ? withTerminalCatalog(s, terminals) : {})
    }))
    if (terminals) pruneTerminalWorkTabs(userTerminals(useCore.getState()))
    restoreWorkspace()
  } catch (error) {
    if (sequence === loadSequence && rpc === useCore.getState().rpc) showError(String(error))
  }
}

function resetSpace() {
  ++loadSequence
  showGlobalPage('conversations')
  useCore.setState(s => {
    const terminals = visibleTerminals(s.terminals)
    return {
      nodes: [], conversationDraftProjects: null, conversationDraftFrom: null, conversationDraftTarget: null, projectSessionNodeId: null, selectedNodeId: null, filesFolders: null,
      ...withTerminalCatalog(s, terminals)
    }
  })
  void refreshSpace()
}

usePreferences.subscribe((next, prev) => {
  if (next.activeSpaceId !== prev.activeSpaceId) resetSpace()
})

export function switchSpace(spaceId: string) {
  const prefs = usePreferences.getState()
  if (spaceId === prefs.activeSpaceId) {
    resetSpace()
    return
  }
  const spaceSplits = { ...prefs.spaceSplits, [prefs.activeSpaceId]: { panes: prefs.splitPanes, last: prefs.splitLast } }
  const next = spaceSplits[spaceId]
  usePreferences.setState({ activeSpaceId: spaceId, splitPanes: next?.panes ?? [], splitLast: next?.last ?? [], spaceSplits })
}

const workbenchWrites = new Map<string, Promise<WorkbenchSpaceV2 | null>>()

type WorkbenchPatch = Partial<RpcParams<'workbenchesV2.save'>>

export async function saveWorkbench(id: string, patch: WorkbenchPatch | ((space: WorkbenchSpaceV2) => WorkbenchPatch)) {
  const write = async () => {
    const current = useCore.getState().spaces.find(space => space.id === id)
    const updates = typeof patch === 'function' ? current && patch(current) : patch
    if (!updates) return null
    const saved = await perform(rpc => rpc.call('workbenchesV2.save', WorkflowSpaceInput.parse({ ...current, ...updates, id })))
    if (saved) useCore.setState(s => ({
      spaces: s.spaces.some(space => space.id === id)
        ? s.spaces.map(space => space.id === id && space.updatedAt <= saved.updatedAt ? saved : space)
        : [...s.spaces, saved]
    }))
    return saved
  }
  // The RPC replaces a whole workbench. Apply each form's patch to the latest acknowledged row.
  const prior = workbenchWrites.get(id)
  const pending = prior ? prior.then(write) : write()
  workbenchWrites.set(id, pending)
  try { return await pending } finally {
    if (workbenchWrites.get(id) === pending) workbenchWrites.delete(id)
  }
}

function spaceProjectPatch(projects: WorkspaceProject[]): WorkbenchPatch {
  return {
    projects,
    // Older clients can read up to 20 local paths from this field.
    projectPaths: projects.filter(project => project.nodeId === 'local').map(project => project.path).slice(0, 20)
  }
}

export async function addSpaceProjects(spaceId: string, additions: readonly WorkspaceProject[]): Promise<boolean> {
  return Boolean(await saveWorkbench(spaceId, space => spaceProjectPatch(spaceProjects({
    projects: [...spaceProjects(space), ...additions], projectPaths: []
  }))))
}

export async function removeSpaceProject(spaceId: string, target: Pick<WorkspaceProject, 'nodeId' | 'path'>): Promise<boolean> {
  return Boolean(await saveWorkbench(spaceId, space => spaceProjectPatch(spaceProjects(space)
    .filter(project => project.nodeId !== target.nodeId || project.path !== target.path))))
}

export function openConversationDraft(projects?: readonly string[], from: CoreState['conversationDraftFrom'] = null, nodeId?: string, agent?: AgentKind): void {
  const { space } = activeSpaceSnapshot()
  const tab: WorkTab = {
    kind: 'draft', id: crypto.randomUUID(), paths: [...(projects ?? space.projectPaths.slice(0, MAX_CONVERSATION_PROJECTS))], from,
    target: nodeId ? { nodeId, agent } : null
  }
  const legacy = from?.key ?? `new-conversation:${space.id}`
  const draft = composerDraft(legacy)
  if (draft !== EMPTY_DRAFT) {
    saveComposerDraft(tab.id, draft)
    saveComposerDraft(legacy, EMPTY_DRAFT)
  }
  activateWorkTab(tab)
}

export function showProjectSessions(nodeId = 'local'): void {
  setSection('nodes')
  useCore.setState({ projectSessionNodeId: nodeId, selectedNodeId: nodeId })
}

export function showNodeDetails(nodeId: string): void {
  setSection('nodes')
  useCore.setState({ projectSessionNodeId: null, selectedNodeId: nodeId })
}

export function openConnectNode(): void {
  useCore.setState({ section: 'nodes', settingsOpen: false, connectNodePrompt: true })
}

export function clearConnectNodePrompt(): void {
  useCore.setState({ connectNodePrompt: false })
}

export function conversationDraftVisible(state: Pick<CoreState, 'section' | 'conversationDraft' | 'selectedConversationId' | 'settingsOpen'>): boolean {
  return !state.settingsOpen && state.section === 'conversations' && state.conversationDraft && !state.selectedConversationId
}

export function openNewConversationDraft(projects?: readonly string[]): void {
  const current = useCore.getState()
  if (projects === undefined && conversationDraftVisible(current)) return
  openConversationDraft(projects)
}

export function closeConversationDraft(): void {
  closeWorkTab(`draft:${useCore.getState().conversationDraftKey}`)
}

export function activateWorkTab(tab: WorkTab): void {
  const state = useCore.getState()
  switch (tab.kind) {
    case 'conversation': {
      const chat = state.conversations[tab.id]
      if (chat && chat.deletion?.state !== 'running') selectConversation(tab.id, true)
      break
    }
    case 'terminal':
      resumeTerminalTab(tab.id)
      break
    case 'draft':
      rememberWorkTab(tab)
      useCore.setState({
        ...clearSelection, section: 'conversations', settingsOpen: false, conversationDraft: true, conversationDraftKey: tab.id,
        conversationDraftProjects: { paths: tab.paths }, conversationDraftFrom: tab.from, conversationDraftTarget: tab.target
      })
      break
  }
}

export function closeWorkTab(key: string): void {
  const layout = workspaceOf()
  const tab = layout.tabs.find(tab => workTabKey(tab) === key)
  if (!tab) return
  const active = layout.active === key
  const panes = savedPanes()
  const partner = tab.kind === 'conversation' && panes?.includes(tab.id) ? closePane(panes, tab.id) : null
  if (partner) usePreferences.setState({ splitPanes: [], splitLast: [] })
  if (tab.kind === 'draft') saveComposerDraft(tab.id, EMPTY_DRAFT)
  updateWorkspace(current => ({ ...current, tabs: current.tabs.filter(tab => workTabKey(tab) !== key), active: active ? null : current.active }))
  if (!active) return
  const { settingsOpen, settingsSection } = useCore.getState()
  if (partner && useCore.getState().conversations[partner]) selectConversation(partner, true)
  else showGlobalPage(isLineTab(tab) ? 'conversations' : layout.page, { settingsOpen, settingsSection })
  if (partner && settingsOpen) useCore.setState({ settingsOpen, settingsSection })
}

export function removeDeletedConversation(id: string): void {
  forgetFileTabs(fileScopeKey({ conversationId: id, roots: [] }))
  const key = `conversation:${id}`
  closeWorkTab(key)
  for (const [spaceId, layout] of Object.entries(usePreferences.getState().workspaceTabs)) {
    if (layout.tabs.some(tab => workTabKey(tab) === key)) {
      updateWorkspace(current => ({ ...current, tabs: current.tabs.filter(tab => workTabKey(tab) !== key), active: current.active === key ? null : current.active }), spaceId)
    }
  }
  const panes = savedPanes()
  const other = panes?.includes(id) ? closePane(panes, id) : null
  if (panes?.includes(id)) usePreferences.setState({ splitPanes: [], splitLast: [] })
  useCore.setState(s => {
    const { [id]: _removed, ...conversations } = s.conversations
    const { [id]: wasUnseen, ...unseen } = s.unseen
    const selectedChildByParent = Object.fromEntries(Object.entries(s.selectedChildByParent)
      .filter(([parent, child]) => parent !== id && child !== id))
    return { conversations, unseen: wasUnseen ? unseen : s.unseen, selectedChildByParent,
      selectedConversationId: s.selectedConversationId === id ? other : s.selectedConversationId }
  })
}

export function completeConversationDraft(draftId: string, created: Conversation): void {
  const spaceId = spaceIdOf(created)
  const layout = workspaceOf(spaceId)
  const draftKey = `draft:${draftId}`
  const draft = layout.tabs.find(tab => tab.kind === 'draft' && tab.id === draftId)
  if (!draft || draft.kind !== 'draft') return
  const tab: WorkTab = { kind: 'conversation', id: created.id }
  const active = layout.active === draftKey
  updateWorkspace(current => ({
    ...current, tabs: current.tabs.filter(each => workTabKey(each) !== workTabKey(tab)).map(each => workTabKey(each) === draftKey ? tab : each),
    active: active ? workTabKey(tab) : current.active
  }), spaceId)
  if (active && usePreferences.getState().activeSpaceId === spaceId && !useCore.getState().settingsOpen) selectConversation(created.id, true)
}

function restoreWorkspace(): void {
  const layout = workspaceOf()
  const tab = layout.tabs.find(tab => workTabKey(tab) === layout.active)
  const state = useCore.getState()
  if (!tab || !isLineTab(tab) || state.section !== 'conversations' || state.settingsOpen) return
  const current = {
    conversation: state.selectedConversationId,
    terminal: state.terminalWorkTabId, draft: state.conversationDraft ? state.conversationDraftKey : null
  }
  if (current[tab.kind] !== tab.id) activateWorkTab(tab)
}

// Whether core writes a commit message with the target's agent (git.commitMessage).
export function useCommitMessageSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('commit-message') ?? false)
}

// Whether core puts conversations away (conversations.setArchived).
export function useConversationArchiveSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-archive') ?? false)
}

export function setSettingsOpen(open: boolean, section: string | null = null, agentNodeId = 'local'): void {
  if (open && section === 'nodes') {
    setSection('nodes')
    return
  }
  if (open && section === 'session-import') {
    showProjectSessions('local')
    useCore.setState({ settingsSection: null })
    return
  }
  useCore.setState({ settingsOpen: open, settingsSection: section === 'support' ? 'about' : section, settingsAgentNodeId: agentNodeId })
  if (!open) restoreWorkspace()
}
export function setSchedulesOpen(open: boolean): void { setSettingsOpen(open, 'schedules') }
export function useSchedulesOpen(): boolean { return useCore(s => s.settingsOpen && s.settingsSection === 'schedules') }
export function openUsageCard(agent: AgentKind | null): void {
  useCore.setState({ usageCardAgent: agent })
}

function byAgent(usage: AgentUsage[], accounts: AgentAccounts | null): Partial<Record<AgentKind, AgentUsage>> {
  return Object.fromEntries(usage.filter((entry) => usageAccount(entry) === activeAccount(accounts, entry.agent)).map((entry) => [entry.agent, entry]))
}

function withUsage(list: AgentUsage[], accounts: AgentAccounts | null): Pick<CoreState, 'usage' | 'accountUsage'> {
  return { accountUsage: list, usage: byAgent(list, accounts) }
}

export async function refreshUsage(): Promise<void> {
  const usage = await perform((rpc) => rpc.call('usage.refresh', { windowKinds: [...USAGE_WINDOW_KINDS] }))
  if (usage) {
    useCore.setState((s) => withUsage(usage, s.accounts))
  }
}

const nodeUsageRequests = new Map<string, {
  rpc: RpcConnection
  spaceId: string
  forceRefresh: boolean
  pending: Promise<void>
}>()

export async function loadNodeUsage(nodeId: string, spaceId: string, forceRefresh = false): Promise<void> {
  if (nodeId === 'local') {
    if (forceRefresh) await refreshUsage()
    return
  }
  const { rpc } = useCore.getState()
  if (!rpc) return
  const current = nodeUsageRequests.get(nodeId)
  if (current?.rpc === rpc && current.spaceId === spaceId && (current.forceRefresh || !forceRefresh)) return current.pending
  const pending = rpc.call(forceRefresh ? 'usage.refresh' : 'usage.list', { nodeId, spaceId, windowKinds: [...USAGE_WINDOW_KINDS] })
    .then(list => {
      if (nodeUsageRequests.get(nodeId)?.pending !== pending || useCore.getState().rpc !== rpc) return
      const usage = byAgent(list, null)
      for (const entry of list) {
        const reading = usage[entry.agent]
        if (!reading || (reading.status === 'signed-out' && entry.status !== 'signed-out')) usage[entry.agent] = entry
      }
      useCore.setState(s => ({
        remoteUsageByNode: { ...s.remoteUsageByNode, [nodeId]: usage },
        remoteAccountUsageByNode: { ...s.remoteAccountUsageByNode, [nodeId]: list }
      }))
    }, () => {})
    .finally(() => {
      if (nodeUsageRequests.get(nodeId)?.pending === pending) nodeUsageRequests.delete(nodeId)
    })
  nodeUsageRequests.set(nodeId, { rpc, spaceId, forceRefresh, pending })
  return pending
}

// Signs in to a new account in the terminal panel, which opens on it.
export async function addAccount(agent: AgentKind, label: string | null): Promise<void> {
  const added = await perform((rpc) => rpc.call('accounts.add', { agent, label }))
  if (added) showTerminalOf(added.terminal)
}

export async function signInAccount(agent: AgentKind, id: string): Promise<void> {
  const terminal = await perform((rpc) => rpc.call('accounts.login', { agent, id }))
  if (terminal) showTerminalOf(terminal)
}

export async function renameAccount(agent: AgentKind, id: string, label: string | null): Promise<void> {
  await perform((rpc) => rpc.call('accounts.rename', { agent, id, label }))
}

export async function removeAccount(agent: AgentKind, id: string): Promise<void> {
  await perform((rpc) => rpc.call('accounts.remove', { agent, id }))
}

export async function activateAccount(agent: AgentKind, id: string): Promise<void> {
  const accounts = await perform((rpc) => rpc.call('accounts.activate', { agent, id }))
  if (accounts) useCore.setState((s) => ({ accounts, ...withUsage(s.accountUsage, accounts) }))
}

export async function setAccountAutoSwitch(autoSwitch: boolean): Promise<void> {
  const accounts = await perform((rpc) => rpc.call('accounts.setAutoSwitch', { autoSwitch }))
  if (accounts) useCore.setState((s) => ({ accounts, ...withUsage(s.accountUsage, accounts) }))
}

function showTerminalOf(terminal: Terminal): void {
  useCore.setState((s) => ({
    terminals: s.terminals.some((each) => each.id === terminal.id) ? s.terminals : [...s.terminals, terminal],
    activeTerminalId: terminal.id,
    ...shownUtilityPanel(s, 'terminal')
  }))
}

// Fails with core's own words, for the usage card to show beside the button pressed; the usage it
// reads again afterwards comes in as usage.changed.
export async function spendResetCredit(agent: AgentKind, requestId: string, creditId?: string, account?: string): Promise<ResetCreditOutcome> {
  const { rpc } = useCore.getState()
  if (!rpc) {
    throw new Error(t('coreStore.notConnectedToConclaveCore'))
  }
  return (await rpc.call('usage.useResetCredit', { agent, requestId, creditId, ...(account ? { account } : {}) })).outcome
}

export function useChatOptionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('chat-options') ?? false)
}

// Whether a chat message can carry images.
export function useChatImagesSupported(nodeId?: string): boolean {
  return useCore((s) => workspaceFeatureSupported(s.rpc?.features, 'chat-images', nodeId))
}

export function useRemoteWorkspaceSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('remote-node-workspace') ?? false)
}

// Whether core can look a file up by name in the projects (projects.findFile).
export function useFindFileSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('find-file') ?? false)
}

// Whether core can search the projects for the composer's @ menu (projects.searchFiles).
// A core that sends a scheduled message's pictures with it.
export function useScheduleImagesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('schedule-images') ?? false)
}

// A core that carries a plan out in any permission mode the stage offers, not only ask or edits.
export function usePlanModesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('plan-modes') ?? false)
}

export function useFileMentionsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('file-mentions') ?? false)
}

export function useConversationWorktreesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-worktrees') ?? false)
}

export function useStartBranchSupported(nodeId?: string): boolean {
  return useCore((s) => workspaceFeatureSupported(s.rpc?.features, 'conversation-start-branch', nodeId))
}

// Whether core keeps conversations pinned to the top of the list.
export function useConversationPinSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('conversation-pin') ?? false)
}

// Core can record the raw traffic with chat agents (settings → 调试) and serves it to the inspector.
export function useWireLogSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('wire-log') ?? false)
}

// Whether the inspectors offer 原始数据: core keeps a wire log and the user has it on.
export function useWireLogShown(): boolean {
  const supported = useWireLogSupported()
  return useCore((s) => supported && (s.chatSettings?.wireLog ?? false))
}

export function useProjectConfigEditSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('project-config-edit') ?? false)
}

export function useSkillsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('skills-library') ?? false)
}

export function useAccountsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('agent-accounts') ?? false)
}

export function useSessionImportSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('session-import') ?? false)
}

export function useMcpServersSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('mcp-servers') ?? false)
}

export function useUsageLimitSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('usage-limit') ?? false)
}

export async function setChatSettings(patch: Partial<ChatSettings>): Promise<void> {
  const settings = await perform((rpc) => rpc.call('system.setChatSettings', patch))
  if (settings) useCore.setState({ chatSettings: settings })
}

export function useEnvironmentSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('environment') ?? false)
}

// Looks at the machine again, for the user who has just installed something.
export async function refreshEnvironment(nodeId = 'local'): Promise<void> {
  const environment = await perform((rpc) => rpc.call('system.environment', { refresh: true, ...agentNodeScope(rpc, nodeId) }))
  if (environment) receiveEnvironment(environment, nodeId)
}

export async function runSmokeTest(agent?: AgentKind): Promise<AgentSmokeTestResult | null> {
  const result = await perform((rpc) => rpc.call('agent.smokeTest', { agent }))
  return result ?? null
}

export function useAwakeSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('keep-awake') ?? false)
}

export async function setAwakeMode(mode: ComputerAwakeStatus['mode']): Promise<void> {
  const status = await perform((rpc) => rpc.call('system.setAwakeMode', { mode }))
  if (status) useCore.setState({ awake: status })
}

export function useTerminalCommandsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('terminal-commands') ?? false)
}

export function useChatCommandsSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('chat-commands') ?? false)
}

// Whether core starts scheduled conversations and resumes interrupted turns (schedules.*).
export function useSchedulesSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('schedules') ?? false)
}

export function showError(message: string): void {
  useCore.setState({ error: message })
}

export function dismissError(): void {
  useCore.setState({ error: null })
}

// Runs an RPC action and turns a rejection into a visible, localized message.
export async function perform<T>(action: (rpc: RpcConnection) => Promise<T>): Promise<T | null> {
  const { rpc } = useCore.getState()
  if (!rpc) {
    useCore.setState({ error: t('coreStore.notConnectedToConclaveCore') })
    return null
  }
  try {
    return await withProjectTrust(rpc, action)
  } catch (error) {
    if (error === DECLINED) return null
    const message =
      error instanceof RpcError && error.reason
        ? reasonText(error.reason, error.message)
        : error instanceof Error
          ? error.message
          : String(error)
    useCore.setState({ error: message })
    return null
  }
}

const DECLINED = Symbol('declined')

// A start or submit refused until the user allows a project's setup and check is asked about and
// tried again; each project is asked at most once. Declining ends it without an error.
async function withProjectTrust<T>(rpc: RpcConnection, action: (rpc: RpcConnection) => Promise<T>): Promise<T> {
  const asked = new Set<string>()
  for (;;) {
    try {
      return await action(rpc)
    } catch (error) {
      if (!(error instanceof RpcError) || error.reason !== 'project-config-untrusted' || asked.has(error.message)) throw error
      asked.add(error.message)
      const info = await rpc.call('projects.config', { path: error.message })
      if (!info) throw error
      if (!info.trusted) {
        if (!(await askProjectTrust(info))) throw DECLINED
        await rpc.call('projects.trustConfig', { path: info.path, hash: info.hash })
      }
    }
  }
}

// Focus belongs to the browser tab. Core keeps the remote conversation and terminal alive.
function rememberFocusOnReload() {
  const chatKey = 'conclave.splitFocus'
  const terminalKey = 'conclave.remoteTerminal'
  window.addEventListener('pagehide', () => {
    const state = useCore.getState()
    const activeChat = state.selectedConversationId ? state.conversations[state.selectedConversationId] : undefined
    const focus = !state.settingsOpen && (visiblePanes(state) || activeChat?.nodeId) ? state.selectedConversationId : null
    const terminal = state.terminalPanelOpen ? state.terminals.find(each => each.id === state.activeTerminalId && each.nodeId) : undefined
    try {
      if (focus) sessionStorage.setItem(chatKey, focus)
      else sessionStorage.removeItem(chatKey)
      if (terminal) sessionStorage.setItem(terminalKey, terminal.id)
      else sessionStorage.removeItem(terminalKey)
    } catch { /* Browsers with storage disabled still support in-memory splits. */ }
  })
  try { return { chat: sessionStorage.getItem(chatKey), terminal: sessionStorage.getItem(terminalKey) } }
  catch { return { chat: null, terminal: null } }
}

const RETRY_MS = 1000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// One loop for the app's lifetime; survives core restarts (new port and token).
export function startCoreConnection(): void {
  const focus = rememberFocusOnReload()
  void (async () => {
    for (;;) {
      const endpoint = await resolveCoreEndpoint()
      if (!endpoint) {
        useCore.setState({ connection: 'waiting-for-core', rpc: null })
        await sleep(RETRY_MS)
        continue
      }
      try {
        useCore.setState({ connection: 'connecting' })
        const rpc = await connectRpc(coreUrl(endpoint))
        let initialized = false
        const conversationChanges = new Map<string, Conversation | null>()
        let changedSchedules: ScheduledRun[] | null = null
        useCore.setState({ agentCli: {}, agentCliByNode: { local: {} } })
        rpc.on('git.changed', () => useCore.setState((s) => ({ gitRevision: s.gitRevision + 1 })))
        rpc.on('conversations.changed', ({ conversation }) => {
          if (!initialized) conversationChanges.set(conversation.id, conversation)
          if (conversation.deletion?.state === 'running') {
            const panes = savedPanes()
            const other = panes?.includes(conversation.id) ? closePane(panes, conversation.id) : null
            if (other) usePreferences.setState({ splitPanes: [], splitLast: [] })
            const state = useCore.getState()
            if (state.selectedConversationId === conversation.id) {
              const { settingsOpen, settingsSection } = state
              if (other && state.conversations[other]) selectConversation(other, true)
              else selectConversation(null)
              if (settingsOpen) useCore.setState({ settingsOpen, settingsSection })
            }
          }
          useCore.setState(s => {
            const { [conversation.id]: wasUnseen, ...others } = s.unseen
            const clear = conversation.archivedAt != null || conversation.deletion?.state === 'running'
            const unseen = finishedUnseen(s, s.conversations[conversation.id], conversation)
              ? boundedUnseen({ ...others, [conversation.id]: true }) : clear && wasUnseen ? others : s.unseen
            return { unseen, conversations: { ...s.conversations, [conversation.id]: conversation } }
          })
        })
        rpc.on('conversations.deleted', ({ id }) => {
          if (!initialized) conversationChanges.set(id, null)
          removeDeletedConversation(id)
        })
        rpc.on('conversations.chatItems', ({ conversationId, items }) => receiveChatItems(conversationId, items))
        rpc.on('conversations.chatDelta', ({ conversationId, stageId, itemId, append }) => receiveChatDelta(conversationId, stageId, itemId, append))
        rpc.on('conversations.chatReplay', ({ conversationId, items, before }) => setChatPage(conversationId, { items, before }))
        rpc.on('conversations.chatCatalogChanged', ({ agent, catalog, nodeId }) => receiveAgentCatalog(agent, catalog, nodeId))
        rpc.on('system.awakeChanged', ({ status }) => useCore.setState({ awake: status }))
        rpc.on('system.chatSettingsChanged', ({ settings }) => useCore.setState({ chatSettings: settings }))
        rpc.on('system.agentCliChanged', ({ status, nodeId = 'local' }) => receiveCliStatuses(nodeId, [status]))
        rpc.on('system.environmentChanged', ({ environment, nodeId }) => receiveEnvironment(environment, nodeId))
        rpc.on('usage.changed', ({ usage }) =>
          useCore.setState((s) => withUsage([...s.accountUsage.filter((entry) => entry.agent !== usage.agent || usageAccount(entry) !== usageAccount(usage)), usage], s.accounts))
        )
        rpc.on('accounts.changed', ({ accounts }) => useCore.setState((s) => ({
          accounts,
          // A reading of an account removed goes with it.
          ...withUsage(s.accountUsage.filter((entry) => !accountsSupported(entry.agent) || accounts.accounts.some((each) => each.agent === entry.agent && each.id === usageAccount(entry))), accounts)
        })))
        // The last shell exiting puts the panel away, as closing the last tab would.
        rpc.on('terminals.changed', ({ terminals: all }) => {
          ++terminalCatalogRevision
          const terminals = visibleTerminals(all)
          useCore.setState(s => withTerminalCatalog(s, terminals))
          pruneTerminalWorkTabs(userTerminals(useCore.getState()))
        })
        rpc.on('terminalCommands.changed', ({ commands }) => useCore.setState({ terminalCommands: commands }))
        rpc.on('chatCommands.changed', ({ commands }) => useCore.setState({ chatCommands: commands }))
        rpc.on('skills.changed', ({ repos }) => useCore.setState({ skillRepos: repos }))
        rpc.on('mcpServers.changed', ({ servers }) => useCore.setState({ mcpServers: servers }))
        rpc.on('schedules.changed', ({ runs }) => {
          if (!initialized) changedSchedules = runs
          useCore.setState({ schedules: runs, schedulesError: false })
        })
        let spaceVersion = 0
        const reloadSpaces = async () => {
          const version = ++spaceVersion
          const spaces = await rpc.call('workbenchesV2.list', {})
          if (version !== spaceVersion) return
          useCore.setState({ spaces })
          const saved = usePreferences.getState().activeSpaceId
          if (!spaces.some(space => space.id === saved)) switchSpace(activeSpaceSnapshot().space.id)
        }
        rpc.on('workbenchV2.changed', ({ entity }) => {
          if (entity === 'space') void reloadSpaces().then(refreshSpace).catch(error => showError(String(error)))
          else if (entity === 'node') void refreshSpace()
        })
        await reloadSpaces()
        const conversations = await rpc.call('conversations.list', { includeTasks: true })
        const usage = await rpc.call('usage.list', { windowKinds: [...USAGE_WINDOW_KINDS] }).catch(() => null)
        const terminals = visibleTerminals(await rpc.call('terminals.list', rpc.features.includes('core-node-federation') ? { spaceId: activeSpaceSnapshot().space.id } : {}).catch(() => []))
        const terminalCommands = rpc.features.includes('terminal-commands') ? await rpc.call('terminalCommands.list', {}).catch(() => []) : []
        if (rpc.features.includes('keep-awake')) void rpc.call('system.awakeStatus', {}).then((awake) => useCore.setState({ awake })).catch(() => {})
        if (rpc.features.includes('prompt-suggestions')) void rpc.call('system.chatSettings', {}).then((chatSettings) => useCore.setState({ chatSettings })).catch(() => {})
        const schedules = rpc.features.includes('schedules') ? await rpc.call('schedules.list', {}).catch(() => null) : []
        if (rpc.features.includes('chat-commands')) void rpc.call('chatCommands.list', {}).then((chatCommands) => useCore.setState({ chatCommands })).catch(() => {})
        if (rpc.features.includes('skills-library')) void rpc.call('skills.list', {}).then((skillRepos) => useCore.setState({ skillRepos })).catch(() => {})
        if (rpc.features.includes('mcp-servers')) void rpc.call('mcpServers.list', {}).then((mcpServers) => useCore.setState({ mcpServers })).catch(() => {})
        const accounts = rpc.features.includes('agent-accounts') ? await rpc.call('accounts.list', {}).catch(() => null) : null
        if (rpc.features.includes('environment')) void rpc.call('system.environment', {}).then((environment) => receiveEnvironment(environment)).catch(() => {})
        const catalog = replaySummaryChanges(conversations, conversationChanges)
        useCore.setState((s) => ({
          rpc,
          connection: 'connected',
          conversations: catalog, schedules: changedSchedules ?? schedules ?? [],
          schedulesError: (changedSchedules ?? schedules) === null,
          accounts, ...(usage ? withUsage(usage, accounts) : { usage: null, accountUsage: [] }),
          ...withTerminalCatalog(s, terminals), terminalCommands
        }))
        if (focus.chat) {
          const state = useCore.getState()
          const panes = savedPanes()
          const spaceId = activeSpaceSnapshot().space.id
          const chat = state.conversations[focus.chat]
          const remote = chat?.nodeId && spaceIdOf(chat) === spaceId && !chat.workflowManaged
          const split = panes?.includes(focus.chat) && panes.every(id => splitPartner(state.conversations[id], spaceId))
          if ((split || remote) && !usePreferences.getState().workspaceTabs[spaceId] &&
              !state.settingsOpen) {
            selectConversation(focus.chat)
          }
          focus.chat = null
        }
        if (focus.terminal && terminals.some(terminal => terminal.id === focus.terminal)) showTerminal(focus.terminal)
        focus.terminal = null
        restoreWorkspace()
        const state = useCore.getState()
        if (state.section === 'conversations' && !state.settingsOpen && !state.selectedConversationId && !state.conversationDraft) {
          const spaceId = activeSpaceSnapshot().space.id
          if (!Object.hasOwn(usePreferences.getState().workspaceTabs, spaceId)) setSection('conversations')
        }
        initialized = true
        conversationChanges.clear()
        await refreshSpace()
        await rpc.closed
      } catch {
        // Retry the handshake when core restarts.
      }
      useCore.setState({ rpc: null, connection: 'connecting', environment: null, environmentByNode: {}, agentCatalogStates: {} })
      await sleep(RETRY_MS)
    }
  })()
}
