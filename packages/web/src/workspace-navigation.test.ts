import { seedSpace, space, chat, node, wire, id } from '../test/workbench-fixture'
import { initialAgentCliStatus } from '@conclave/protocol'
import { expect, it } from 'vitest'
import {
  activeSpaceSnapshot, activateWorkTab, closeConversationDraft, closeSplitPane, closeWorkTab, completeConversationDraft,
  conversationDraftVisible, filesContext, filesScope, installAgentCli, openBeside, openConversationDraft,
  openNewConversationDraft, openUsageCard, resumeTerminalTab, selectConversation, setSchedulesOpen, setSection,
  setSettingsOpen, showConversationChanges, showConversationPlan, showFilesPanel, showInspectorFile, showNodeDetails,
  showProjectSessions, showTerminal, switchSpace, toggleSplit, toggleTerminalPanel, refreshSpace, upgradeAgentCli, useCore
} from './core-store'
import { usePreferences } from './preferences'
import { conversationSurface } from './components/chat-surface'
import { WorkspaceTabs } from './workspace-tabs'

const state = useCore.getState
const prefs = usePreferences.getState

it('opens on Lines', () => {
  expect(state()).toMatchObject({ section: 'conversations', selectedConversationId: null, conversationDraft: false })
})

it('selects a Line by its stable ID', () => {
  seedSpace()
  selectConversation(chat.id)
  expect(state()).toMatchObject({ selectedConversationId: chat.id, conversationDraft: false })
  expect(prefs().workspaceTabs[space.id]?.active).toBe(`conversation:${chat.id}`)
})

it('closes the active Line tab without deleting its record', () => {
  seedSpace()
  selectConversation(chat.id)
  closeWorkTab(`conversation:${chat.id}`)
  expect(state()).toMatchObject({ section: 'conversations', selectedConversationId: null, conversations: { [chat.id]: chat } })
})

it('clears the Line unread marker on opening its conversation', () => {
  seedSpace()
  useCore.setState({ unseen: { [chat.id]: true } })
  selectConversation(chat.id)
  expect(state()).toMatchObject({ selectedConversationId: chat.id, unseen: {} })
})

it("ignores a conversation selected from another space", () => {
  seedSpace()
  useCore.setState({ conversations: { [chat.id]: { ...chat, spaceId: 'private' } } })
  selectConversation(chat.id)
  expect(state().selectedConversationId).toBeNull()
  expect(state().section).toBe('conversations')
})

it("opens an empty draft without leaving a conversation row", () => {
  seedSpace()
  openNewConversationDraft()
  expect(state().conversationDraft).toBe(true)
  expect(state().selectedConversationId).toBeNull()
  expect(Object.keys(state().conversations)).toEqual([chat.id])
})

it('restores draft target and project without any legacy RPCs', () => {
  seedSpace()
  const { sent } = wire()
  openConversationDraft(['/worktree'], null, node.id, 'pi')
  const key = state().conversationDraftKey
  const [saved] = WorkspaceTabs.parse(prefs().workspaceTabs[space.id]).tabs
  expect(saved).toEqual({ kind: 'draft', id: key, paths: ['/worktree'], from: null, target: { nodeId: node.id, agent: 'pi' } })
  setSection('map')
  activateWorkTab(saved!)
  expect(state().conversationDraftTarget).toEqual({ nodeId: node.id, agent: 'pi' })
  expect(sent).toEqual([])
})

it("preserves a visible draft until explicitly replaced", () => {
  openNewConversationDraft(['/repo'])
  const key = state().conversationDraftKey
  openNewConversationDraft()
  expect(state().conversationDraftKey).toBe(key)
  expect(state().conversationDraftProjects).toEqual({ paths: ['/repo'] })
  expect(conversationDraftVisible(state())).toBe(true)
})

it("starts a new draft with new explicit projects", () => {
  openNewConversationDraft(['/one'])
  const key = state().conversationDraftKey
  openNewConversationDraft(['/two'])
  expect(state().conversationDraftKey).not.toBe(key)
  expect(state().conversationDraftProjects).toEqual({ paths: ['/two'] })
  expect(state().conversationDraftFrom).toBeNull()
})

it("opens a fresh draft after returning from a conversation", () => {
  seedSpace()
  openConversationDraft()
  const key = state().conversationDraftKey
  selectConversation(chat.id)
  openNewConversationDraft()
  expect(state().conversationDraftKey).not.toBe(key)
  expect(state().selectedConversationId).toBeNull()
  expect(state().conversationDraft).toBe(true)
})

it("hides drafts while settings are in front", () => {
  openConversationDraft()
  setSettingsOpen(true, 'agents')
  expect(conversationDraftVisible(state())).toBe(false)
  expect(state().settingsSection).toBe('agents')
  expect(state().conversationDraft).toBe(true)
})

it("closes a free draft back to Lines, not a retired page", () => {
  seedSpace()
  setSection('map')
  openConversationDraft()
  closeConversationDraft()
  expect(state().section).toBe('conversations')
  expect(state().conversationDraft).toBe(false)
  expect(prefs().activeSpaceId).toBe(space.id)
})

it("opens schedules as a settings section", () => {
  setSchedulesOpen(true)
  expect(state().settingsOpen).toBe(true)
  expect(state().settingsSection).toBe('schedules')
  expect(state().section).toBe('conversations')
})

it('returns from settings to the same Line', () => {
  seedSpace()
  selectConversation(chat.id)
  setSettingsOpen(true, 'usage')
  setSettingsOpen(false)
  expect(state()).toMatchObject({ selectedConversationId: chat.id, settingsOpen: false, settingsSection: null })
})

it('opens the chosen node details in the active space', () => {
  seedSpace()
  showNodeDetails(node.id)
  expect(state()).toMatchObject({ section: 'nodes', selectedNodeId: node.id, projectSessionNodeId: null })
  expect(activeSpaceSnapshot().space).toEqual(space)
})

it('routes imported project sessions to the chosen node', () => {
  seedSpace()
  showProjectSessions(node.id)
  expect(state()).toMatchObject({ section: 'nodes', selectedNodeId: node.id, projectSessionNodeId: node.id })
})

it('clears the imported session target when opening node details', () => {
  seedSpace()
  showProjectSessions(node.id)
  showNodeDetails('local')
  expect(state()).toMatchObject({ section: 'nodes', selectedNodeId: 'local', projectSessionNodeId: null, spaces: [space] })
})

it('activates the new Line when its draft is saved', () => {
  seedSpace()
  openConversationDraft(['/repo'])
  completeConversationDraft(state().conversationDraftKey, chat)
  expect(state()).toMatchObject({ selectedConversationId: chat.id, conversationDraft: false })
  expect(prefs().workspaceTabs[space.id]?.active).toBe(`conversation:${chat.id}`)
})

it("follows the selected conversation projects in Files", () => {
  seedSpace()
  selectConversation(chat.id)
  expect(filesContext(state()).key).toBe('conversation:' + chat.id)
  expect(filesScope(state())?.roots).toEqual(chat.projectPaths)
  expect(filesScope(state())?.conversationId).toBe(chat.id)
})

it('does not invent a project scope while viewing the Git Graph', () => {
  seedSpace()
  selectConversation(chat.id)
  setSection('map')
  expect(filesContext(state())).toEqual({ key: 'map', scope: null })
})

it('keeps a remote Line path out of the local file picker', () => {
  seedSpace()
  useCore.setState({ conversations: { [chat.id]: { ...chat, nodeId: node.id } } })
  selectConversation(chat.id)
  expect(filesContext(state()).scope).toBeNull()
  wire(['remote-node-workspace'])
  expect(filesContext(state()).scope).toMatchObject({ conversationId: chat.id, roots: chat.projectPaths, nodeId: node.id, spaceId: space.id })
  useCore.setState({ conversations: { [chat.id]: { ...chat, nodeId: node.id, nodeOffline: true } } })
  expect(filesScope(state())).toBeNull()
  expect(state().selectedConversationId).toBe(chat.id)
})

it("keeps an explicitly chosen folder scoped to the selected Line", () => {
  seedSpace()
  selectConversation(chat.id)
  showFilesPanel({ conversationId: null, roots: ['/tmp/example'] })
  expect(filesScope(state())?.roots).toEqual(['/tmp/example'])
  expect(state().filesPanelOpen).toBe(true)
  expect(state().utilityPanelOrder).toEqual(['files'])
})

it("opens the requested conversation plan without losing selection", () => {
  seedSpace()
  selectConversation(chat.id)
  showConversationPlan('p1')
  expect(state().conversationInspectorOpen).toBe(true)
  expect(state().conversationInspectorTab).toBe('plan')
  expect(state().conversationPlan).toBe('p1')
})

it("opens the conversation inspector on a selected file", () => {
  seedSpace()
  selectConversation(chat.id)
  conversationSurface(chat).showFileChange('a.ts', { conversationId: chat.id, fold: 'turn', path: 'a.ts' })
  expect(state().conversationInspectorOpen).toBe(true)
  expect(state().inspectorFile?.project).toBe('/repo')
  expect(state().inspectorFile?.file).toBe('/repo/a.ts')
  expect(conversationSurface(chat).inProject('/external/file')).toBe(false)
})

it("clears the file when returning to a full change list", () => {
  seedSpace()
  showInspectorFile('conversation', chat.id, '/repo', 'a.ts')
  showConversationChanges()
  expect(state().inspectorFile).toBeNull()
  expect(state().conversationInspectorOpen).toBe(true)
  expect(state().conversationInspectorTab).toBe('changes')
})

it("remembers the selected usage account agent", () => {
  seedSpace()
  openUsageCard(chat.agent)
  expect(state().usageCardAgent).toBe(chat.agent)
  expect(state().settingsOpen).toBe(false)
  expect(state().conversationDraft).toBe(false)
})

it('clears nodes and draft targets while switching spaces', () => {
  seedSpace()
  openConversationDraft(['/secret'], null, node.id)
  switchSpace('other')
  expect(state()).toMatchObject({ nodes: [], conversationDraftProjects: null, conversationDraftTarget: null })
  expect(prefs().activeSpaceId).toBe('other')
})

it("saves split partners by space when leaving and returning", () => {
  seedSpace()
  useCore.setState({ conversations: { [chat.id]: chat, [id(20)]: { ...chat, id: id(20) } } })
  selectConversation(chat.id)
  openBeside(id(20))
  switchSpace('private')
  const privatePanes = prefs().splitPanes
  switchSpace(space.id)
  expect(privatePanes).toEqual([])
  expect(prefs().splitPanes).toEqual([chat.id, id(20)])
  expect(state().section).toBe('conversations')
})

it('keeps an independent work tab list per space and never closes a terminal from the strip', () => {
  seedSpace()
  const terminal = { id: id(31), sessionId: 'pty', cwd: '/repo', title: 'Local shell', createdAt: 2, spaceId: space.id }
  useCore.setState({ terminals: [terminal] })
  const client = wire()
  resumeTerminalTab(terminal.id)
  expect(state().terminalWorkTabId).toBe(terminal.id)
  closeWorkTab(`terminal:${terminal.id}`)
  expect(client.sent).toEqual([])
  expect(state().terminals).toEqual([terminal])
  expect(state().section).toBe('conversations')
  useCore.setState({ rpc: null })

  selectConversation(chat.id)
  openConversationDraft(['/first'])
  const first = prefs().workspaceTabs[space.id]?.tabs.find(tab => tab.kind === 'draft')
  openConversationDraft(['/second'])
  if (!first) throw new Error('Missing first draft')
  activateWorkTab(first)
  expect(state().conversationDraftProjects).toEqual({ paths: ['/first'] })
  switchSpace('elsewhere')
  openConversationDraft(['/private'])
  expect(prefs().workspaceTabs.elsewhere?.tabs).toHaveLength(1)
  expect(prefs().workspaceTabs[space.id]?.tabs).toHaveLength(3)
  expect(prefs().workspaceTabs[space.id]?.active).toBe(`draft:${first.id}`)
})

it('records an upgrade terminal without opening the drawer or leaving Settings', async () => {
  const client = wire(['agent-cli-maintenance'])
  setSettingsOpen(true, 'agents')
  const upgrading = upgradeAgentCli('opencode')
  const terminal = { id: id(13), sessionId: 'upgrade', cwd: '/tmp', title: 'Upgrade OpenCode', createdAt: 0 }
  const status = { ...initialAgentCliStatus('opencode'), phase: 'running', terminalId: terminal.id }
  expect(client.sent[0]).toMatchObject({ method: 'system.upgradeAgentCli', params: { agent: 'opencode' } })
  client.respond('system.upgradeAgentCli', { status, terminal })
  await upgrading
  expect(state()).toMatchObject({ settingsOpen: true, settingsSection: 'agents', terminalPanelOpen: false, activeTerminalId: null, terminals: [terminal] })
  expect(state().agentCli.opencode).toEqual(status)
  expect(state().agentCliByNode.local).toBe(state().agentCli)
})

it('does not send a remote upgrade to a primary that cannot honor the node scope', async () => {
  const client = wire(['core-node-federation', 'agent-cli-maintenance'])
  await upgradeAgentCli('opencode', 'build-node')
  expect(client.sent).toEqual([])
  expect(state().error).toContain('unavailable for Agent management')
})

it('opens a CLI install terminal without duplicating an announced tab', async () => {
  const client = wire()
  setSettingsOpen(true, 'agents')
  const opening = installAgentCli('cursor')
  const terminal = { id: id(12), sessionId: 'install', cwd: '/tmp', title: 'Install Cursor', createdAt: 0 }
  useCore.setState({ terminals: [terminal] })
  expect(client.sent[0]).toMatchObject({ method: 'system.installAgentCli', params: { agent: 'cursor' } })
  client.respond('system.installAgentCli', terminal)
  expect(await opening).toEqual(terminal)
  expect(state().terminals).toEqual([terminal])
  expect(state().settingsOpen).toBe(true)
  expect(state().activeTerminalId).toBe(terminal.id)
})

it.each([
  ['archived', { archivedAt: 20 }],
  ['workflow-owned', { workflowManaged: true }],
  ['another space', { spaceId: 'elsewhere' }],
  ['legacy task', { taskId: 'archived-task' }],
  ['delegated', { parentConversationId: id(29) }],
  ['assistant helper', { helperOf: id(51) }]
])('rejects %s sessions dragged beside a free conversation', (_reason, patch) => {
  seedSpace()
  const partner = { ...chat, id: id(22), ...patch }
  useCore.setState({ conversations: { [chat.id]: chat, [partner.id]: partner } })
  selectConversation(chat.id)
  openBeside(partner.id)
  expect(state().selectedConversationId).toBe(chat.id)
  expect(prefs().splitPanes).toEqual([])
  expect(prefs().splitLast).toEqual([])
  expect(state().section).toBe('conversations')
})

it('restores a local split when the most recently active conversation belongs to another space', () => {
  seedSpace()
  const partner = { ...chat, id: id(20), updatedAt: 100 }
  const privateChat = { ...chat, id: id(23), updatedAt: 200, spaceId: 'private' }
  useCore.setState({ conversations: { [chat.id]: chat, [partner.id]: partner, [privateChat.id]: privateChat } })
  selectConversation(chat.id)
  toggleSplit()
  expect(prefs().splitPanes).toEqual([chat.id, partner.id])
  expect(state().selectedConversationId).toBe(chat.id)
  closeSplitPane(chat.id)
  expect(state().selectedConversationId).toBe(partner.id)
  expect(prefs().splitLast).toEqual([chat.id, partner.id])
  expect(prefs().splitPanes).toEqual([])
  toggleSplit()
  expect(prefs().splitPanes).toEqual([chat.id, partner.id])
  expect(state().section).toBe('conversations')
})

it('clears old selections when a synchronized browser preference changes spaces', () => {
  seedSpace()
  selectConversation(chat.id)
  showFilesPanel({ conversationId: null, roots: ['/private'] })
  usePreferences.setState({ activeSpaceId: 'another' })
  expect(state()).toMatchObject({ selectedConversationId: null, filesFolders: null, nodes: [] })
})

it('opens a space conversation from the nodes hub and keeps the focused conversation on a second click', () => {
  seedSpace()
  const other = { ...chat, id: id(79), spaceId: 'other', updatedAt: chat.updatedAt + 1 }
  useCore.setState({ conversations: { [chat.id]: chat, [other.id]: other } })
  selectConversation(chat.id)
  setSection('nodes')
  expect(filesContext(state())).toEqual({ key: 'nodes', scope: null })
  setSection('conversations')
  expect(state().selectedConversationId).toBe(chat.id)
  openConversationDraft(['/sample'])
  const key = state().conversationDraftKey
  setSection('conversations')
  expect(state().conversationDraftKey).toBe(key)
  expect(conversationDraftVisible(state())).toBe(true)
})

it('does not carry node detail selection across spaces', () => {
  seedSpace()
  showNodeDetails(node.id)
  expect(state().selectedNodeId).toBe(node.id)
  switchSpace('private')
  expect(state()).toMatchObject({ selectedNodeId: null, projectSessionNodeId: null, section: 'conversations' })
})

it('routes a node deep link to Nodes without replacing the active Line', () => {
  seedSpace()
  selectConversation(chat.id)
  setSettingsOpen(true, 'nodes')
  expect(state()).toMatchObject({ section: 'nodes', settingsOpen: false, selectedConversationId: chat.id })
  setSettingsOpen(true, 'agents')
  expect(state()).toMatchObject({ settingsOpen: true, settingsSection: 'agents' })
  setSettingsOpen(false)
  expect(state().section).toBe('nodes')
  setSection('conversations')
  expect(state().selectedConversationId).toBe(chat.id)
})

it('keeps an unsent draft when visiting Git Graph and Nodes', () => {
  seedSpace()
  openConversationDraft(['/kept'])
  const key = state().conversationDraftKey
  setSection('map')
  expect(conversationDraftVisible(state())).toBe(false)
  setSection('nodes')
  expect(conversationDraftVisible(state())).toBe(false)
  setSection('conversations')
  expect(conversationDraftVisible(state())).toBe(true)
  expect(state().conversationDraftKey).toBe(key)
  expect(state().conversationDraftProjects?.paths).toEqual(['/kept'])
})


it('opens a real shell when only local, routed, and legacy maintenance records remain', async () => {
  seedSpace()
  const client = wire(['core-node-federation'])
  const base = { cwd: '/tmp', createdAt: 1, command: 'pi update --self' }
  const maintenance = [
    { ...base, id: id(40), sessionId: 'local', maintenance: true, title: 'Upgrade' },
    { ...base, id: id(41), sessionId: 'routed', nodeId: node.id, title: 'Upgrade Pi' },
    { ...base, id: id(42), sessionId: 'legacy', nodeId: node.id, title: '升级 Pi CLI' }
  ]
  const routed = maintenance[1]!
  useCore.setState({ terminals: maintenance, agentCliByNode: { [node.id]: { pi: { ...initialAgentCliStatus('pi'), terminalId: routed.id } } } })
  for (const terminal of maintenance) {
    showTerminal(terminal.id)
    resumeTerminalTab(terminal.id)
  }
  expect(state()).toMatchObject({ terminalPanelOpen: false, terminalWorkTabId: null, activeTerminalId: null })
  expect(prefs().workspaceTabs[space.id]?.tabs ?? []).toEqual([])
  const opening = toggleTerminalPanel()
  expect(client.sent.at(-1)).toMatchObject({ method: 'terminals.open', params: { spaceId: space.id } })
  const shell = { id: id(43), sessionId: 'shell', cwd: '/tmp', title: 'Real shell', createdAt: 2, spaceId: space.id }
  client.respond('terminals.open', shell)
  await opening
  expect(state()).toMatchObject({ terminalPanelOpen: true, activeTerminalId: shell.id, terminals: [...maintenance, shell] })
  const reload = refreshSpace()
  client.respond('nodes.list', [node])
  client.respond('terminals.list', maintenance)
  await reload
  expect(state()).toMatchObject({ terminalPanelOpen: false, activeTerminalId: null, terminals: maintenance })
})
