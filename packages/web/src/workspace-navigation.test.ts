import { seedSpace, space, chat, matter, node, resource, wire, id } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore, selectMatter, selectConversation, setSection, openWorkspaceDrawer, closeWorkspaceDrawer, setSettingsOpen, openConversationDraft, closeConversationDraft, openNewConversationDraft, conversationDraftVisible, filesContext, filesScope, showFilesPanel, showInspectorFile, showConversationChanges, showConversationPlan, openWorkbenchDialog, closeWorkbenchDialog, setSchedulesOpen, setNewMatterOpen, switchSpace, openBeside, closeSplitPane, toggleSplit, openUsageCard, installAgentCli } from './core-store'
import { usePreferences } from './preferences'
import { activateWorkTab, closeWorkTab, completeConversationDraft, openMatterWorkspace, resumeTerminalTab } from './core-store'
import { conversationSurface } from './components/chat-surface'
import { LaunchRecipe } from '@conclave/protocol'
import { WorkspaceTabs } from './workspace-tabs'

const state = useCore.getState
const prefs = usePreferences.getState

it("opens on Lines", () => {
  expect(state().section).toBe('conversations')
  expect(state().selectedMatterId).toBeNull()
  expect(state().newMatterOpen).toBe(false)
})

it("opens the selected matter from its row", () => {
  seedSpace()
  selectMatter(matter.id)
  expect(state().selectedMatterId).toBe(matter.id)
  expect(state().selectedConversationId).toBeNull()
  expect(state().conversationDraft).toBe(false)
})

it("returns to the board without losing the catalog", () => {
  seedSpace()
  selectMatter(matter.id)
  selectMatter(null)
  expect(state().selectedMatterId).toBeNull()
  expect(state().section).toBe('matters')
  expect(state().matters).toEqual([matter])
})

it("clears the matter and unread marker on opening a conversation", () => {
  seedSpace()
  selectMatter(matter.id)
  useCore.setState({ unseen: { [chat.id]: true } })
  selectConversation(chat.id)
  expect(state().unseen).toEqual({})
  expect(state().selectedConversationId).toBe(chat.id)
  expect(state().selectedMatterId).toBeNull()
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

it('opens a matter directly into an unstarted draft with a persisted recipe', () => {
  seedSpace()
  const client = wire()
  const recipe = LaunchRecipe.parse({ id: 'edit', spaceId: space.id, revision: 3, name: 'Editing', preferredLayout: 'tiled', defaultAgent: 'claude' })
  const mounted = { ...matter, resourceIds: [resource.id] }
  useCore.setState({ matters: [mounted] })
  openMatterWorkspace(mounted, recipe)
  const key = state().conversationDraftKey
  expect(state().conversationDraftMatter).toEqual({ id: matter.id, recipe })
  expect(state().conversationDraftProjects).toEqual({ paths: [resource.uriOrPath] })
  expect(state().conversationDraftTarget).toEqual({ nodeId: 'local', agent: 'claude' })
  const saved = WorkspaceTabs.parse(prefs().workspaceTabs[space.id])
  expect(saved.tabs).toMatchObject([{ kind: 'draft', id: key, matter: { id: matter.id, recipe } }])
  expect(client.sent).toEqual([])
  setSection('matters')
  openMatterWorkspace(mounted, { ...recipe, revision: 4, defaultAgent: 'codex' })
  expect(state().conversationDraftKey).toBe(key)
  expect(state().conversationDraftMatter?.recipe?.revision).toBe(3)
  completeConversationDraft(key, chat)
  setSection('matters')
  openMatterWorkspace(mounted)
  expect(state().selectedConversationId).toBe(chat.id)
  expect(prefs().workspaceTabs[space.id]?.tabs).toMatchObject([{ kind: 'conversation', id: chat.id, matterId: matter.id }])
  useCore.setState({ rpc: null })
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
  setSection('delivery')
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

it("returns from settings to an open matter", () => {
  seedSpace()
  selectMatter(matter.id)
  setSettingsOpen(true, 'usage')
  setSettingsOpen(false)
  expect(state().selectedMatterId).toBe(matter.id)
  expect(state().settingsOpen).toBe(false)
  expect(state().settingsSection).toBeNull()
})

it("opens a space edit form for the chosen identifier", () => {
  seedSpace()
  openWorkbenchDialog(space.id)
  expect(state().workbenchDialogOpen).toBe(true)
  expect(state().editingSpaceId).toBe(space.id)
  expect(state().error).toBeNull()
})

it("resets the edit target when adding another space", () => {
  seedSpace()
  openWorkbenchDialog(space.id)
  openWorkbenchDialog(null)
  expect(state().workbenchDialogOpen).toBe(true)
  expect(state().editingSpaceId).toBeNull()
})

it("dismisses a space form without mutating the catalog", () => {
  seedSpace()
  openWorkbenchDialog(space.id)
  closeWorkbenchDialog()
  expect(state().workbenchDialogOpen).toBe(false)
  expect(state().editingSpaceId).toBeNull()
  expect(state().spaces).toEqual([space])
})

it("closes a new matter form after selecting its saved row", () => {
  seedSpace()
  setNewMatterOpen(true)
  selectMatter(matter.id)
  expect(state().newMatterOpen).toBe(false)
  expect(state().selectedMatterId).toBe(matter.id)
  expect(state().matters).toEqual([matter])
})

it("follows the selected conversation projects in Files", () => {
  seedSpace()
  selectConversation(chat.id)
  expect(filesContext(state()).key).toBe('conversation:' + chat.id)
  expect(filesScope(state())?.roots).toEqual(chat.projectPaths)
  expect(filesScope(state())?.conversationId).toBe(chat.id)
})

it("opens local directories attached to matters in Files", () => {
  seedSpace()
  useCore.setState({ matters: [{ ...matter, resourceIds: [resource.id] }] })
  selectMatter(matter.id)
  expect(filesContext(state()).key).toBe('matter:' + matter.id)
  expect(filesScope(state())?.roots).toEqual(['/repo'])
  expect(filesScope(state())?.conversationId).toBeNull()
})

it("keeps a remote resource path out of the local file picker", () => {
  seedSpace()
  useCore.setState({ resources: [{ ...resource, nodeId: node.id }], matters: [{ ...matter, resourceIds: [resource.id] }] })
  selectMatter(matter.id)
  expect(filesContext(state()).scope).toBeNull()
  expect(state().resources[0]?.nodeId).toBe(node.id)
  expect(state().selectedMatterId).toBe(matter.id)
})

it("keeps an explicitly chosen folder scoped to the selected matter", () => {
  seedSpace()
  selectMatter(matter.id)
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

it("clears stale titles, leases and drafts while switching", () => {
  seedSpace()
  openConversationDraft(['/secret'])
  switchSpace('other')
  expect(state().matters).toEqual([])
  expect(state().leases).toEqual([])
  expect(state().nodes).toEqual([])
  expect(state().conversationDraftProjects).toBeNull()
  expect(prefs().activeSpaceId).toBe('other')
})

it("saves split partners by space when leaving and returning", () => {
  seedSpace()
  setSection('matters')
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

  selectMatter(matter.id)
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
  selectMatter(matter.id)
  showFilesPanel({ conversationId: null, roots: ['/private'] })
  usePreferences.setState({ activeSpaceId: 'another' })
  expect(state().selectedMatterId).toBeNull()
  expect(state().filesFolders).toBeNull()
  expect(state().runs).toEqual([])
  expect(state().triggers).toEqual([])
  expect(state().resources).toEqual([])
})

it('opens a space conversation from the nodes hub and keeps the focused conversation on a second click', () => {
  seedSpace()
  const other = { ...chat, id: id(79), spaceId: 'other', updatedAt: chat.updatedAt + 1 }
  useCore.setState({ conversations: { [chat.id]: chat, [other.id]: other } })
  selectMatter(matter.id)
  setSection('nodes')
  expect(filesContext(state())).toEqual({ key: 'nodes', scope: null })
  expect(state().selectedMatterId).toBeNull()
  setSection('conversations')
  expect(state().selectedConversationId).toBe(chat.id)
  openConversationDraft(['/sample'])
  const key = state().conversationDraftKey
  setSection('conversations')
  expect(state().conversationDraftKey).toBe(key)
  expect(conversationDraftVisible(state())).toBe(true)
})

it('resets the workspace configuration target when switching spaces', () => {
  seedSpace()
  openWorkspaceDrawer('resources')
  expect(state()).toMatchObject({ workspaceDrawerOpen: true, workspaceDrawerSection: 'resources', editingSpaceId: space.id })
  closeWorkspaceDrawer()
  expect(state().workspaceDrawerOpen).toBe(false)
  openWorkspaceDrawer('fields')
  switchSpace('private')
  expect(state()).toMatchObject({ workspaceDrawerOpen: false, workspaceDrawerSection: 'workflow', editingSpaceId: null })
})

it('routes a node deep link to Nodes without replacing the active Line', () => {
  seedSpace()
  selectConversation(chat.id)
  setSettingsOpen(true, 'nodes')
  expect(state()).toMatchObject({ section: 'nodes', settingsOpen: false, workspaceDrawerOpen: false, selectedConversationId: chat.id })
  setSettingsOpen(true, 'agents')
  expect(state()).toMatchObject({ settingsOpen: true, settingsSection: 'agents' })
  setSettingsOpen(false)
  expect(state().section).toBe('nodes')
  setSection('conversations')
  expect(state().selectedConversationId).toBe(chat.id)
})

it('keeps an unsent draft when visiting Branch Map and Nodes', () => {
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
