import { beforeEach, describe, expect, it } from 'vitest'
import { Task, WorkbenchSpace, createRpcClient, type Conversation, type RpcConnection } from '@conclave/protocol'
import { actionableItems } from './attention'
import {
  applyWorkbenchesChanged, openAttentionItem, openConversationDraft, selectConversation, selectTask, openOverview, setOverviewFilter, setOverviewScroll, setOverviewView, setRoutinesOpen,
  refreshAttentionSummaries, setInboxOpen, setTaskStarting, openChatWhileStarting, setSchedulesOpen, setSettingsOpen, setWorktreesOpen, switchSpace, useCore,
  clearInspectorFile, closeConversationDraft, conversationDraftVisible, installAgentCli, openNewConversationDraft, showConversationChanges, showInspectorFile, showTaskChanges
} from './core-store'
import { usePreferences } from './preferences'
import { FALLBACK_DEFAULT_SPACE } from './workbench-filter'
import { conversationSurface } from './components/chat-surface'

const task = Task.parse({ id: 'task', title: 'Review me', details: '', status: 'review', conversationId: 'chat', repos: [], dependsOn: [], agent: 'claude', createdAt: 0, updatedAt: 0 })
const chat: Conversation = {
  id: 'chat', title: 'Chat', titleLocked: false, agent: 'claude', workspacePath: '/project',
  projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
  taskId: task.id, chat: { turn: 'awaiting' }
}

beforeEach(() => useCore.setState(useCore.getInitialState(), true))

describe('conversation creation draft', () => {
  it('reuses a visible draft unless closed or given explicit projects', () => {
    const from = { key: 'copy-source', title: 'Copied', configuration: { agent: 'codex' as const, projectPaths: ['/repo'], permissionMode: 'readOnly', model: 'gpt-6-astra', effort: 'low', modelProvider: null } }
    openConversationDraft(['/repo'], null, from)
    const initial = useCore.getState()
    openNewConversationDraft()
    expect(useCore.getState().conversationDraftKey).toBe(initial.conversationDraftKey)
    expect(useCore.getState().conversationDraftFrom).toBe(initial.conversationDraftFrom)
    closeConversationDraft()
    openNewConversationDraft()
    expect(useCore.getState().conversationDraftKey).not.toBe(initial.conversationDraftKey)
    expect(useCore.getState().conversationDraftFrom).toBeNull()
  })

  it('starts a fresh draft after visiting an existing conversation', () => {
    openNewConversationDraft(['/draft-project'])
    const key = useCore.getState().conversationDraftKey
    selectConversation('existing-chat')
    expect(useCore.getState()).toMatchObject({ conversationDraft: false })
    expect(conversationDraftVisible(useCore.getState())).toBe(false)

    openNewConversationDraft()
    expect(useCore.getState().conversationDraftKey).not.toBe(key)
    expect(useCore.getState().conversationDraftProjects).toBeNull()
    expect(conversationDraftVisible(useCore.getState())).toBe(true)
  })

  it.each([
    { settingsOpen: true }, { overviewOpen: true }, { inboxOpen: true }, { worktreesOpen: true }, { routinesOpen: true }
  ])('does not reuse a hidden draft behind the higher-priority page %j', (page) => {
    openNewConversationDraft(['/old-project'])
    const key = useCore.getState().conversationDraftKey
    useCore.setState(page)
    expect(conversationDraftVisible(useCore.getState())).toBe(false)
    openNewConversationDraft()
    expect(useCore.getState().conversationDraftKey).not.toBe(key)
    expect(useCore.getState().conversationDraftProjects).toBeNull()
    expect(conversationDraftVisible(useCore.getState())).toBe(true)
  })
})

describe('CLI installation terminal', () => {
  it('keeps settings open while showing the daemon terminal without duplicating an announced tab', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['agent-cli-installation'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, settingsOpen: true })
    const opening = installAgentCli('cursor')
    const terminal = { id: '00000001-0000-4000-8000-000000000000', sessionId: 'install', cwd: '/home', title: '安装 Cursor CLI', createdAt: 0 }
    useCore.setState({ terminals: [terminal] })
    expect(sent[0]).toMatchObject({ method: 'system.installAgentCli', params: { agent: 'cursor' } })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: terminal }))
    expect(await opening).toEqual(terminal)
    expect(useCore.getState()).toMatchObject({ settingsOpen: true, terminalPanelOpen: true, activeTerminalId: terminal.id, terminals: [terminal] })
  })
})

describe('inspector file navigation', () => {
  it('opens a conversation file from its chat surface and leaves review on the full list', () => {
    const conversation = { ...chat, taskId: null, workspacePath: '/project/api', projectPaths: ['/project/api', '/project/web'] }
    selectConversation(conversation.id)
    useCore.setState({ conversationInspectorTab: 'branch' })
    const surface = conversationSurface(conversation)
    const edit = { conversationId: chat.id, fold: 'turn-1', path: '../web/src/app.ts' }
    surface.showFileChange('../web/src/app.ts', edit)
    expect(useCore.getState()).toMatchObject({
      conversationInspectorOpen: true, conversationInspectorTab: 'changes',
      inspectorFile: { kind: 'conversation', id: chat.id, project: '/project/web', file: '/project/web/src/app.ts', edit }
    })
    expect(surface.inProject('../web/src/app.ts')).toBe(true)
    expect(surface.inProject('/Users/me/.claude/plans/plan.md')).toBe(false)
    const previous = useCore.getState().inspectorFile?.revision
    surface.showFileChange('../web/src/app.ts', edit)
    expect(useCore.getState().inspectorFile?.revision).not.toBe(previous)
    surface.showChanges()
    expect(useCore.getState()).toMatchObject({ conversationInspectorOpen: true, conversationInspectorTab: 'changes', inspectorFile: null })
  })

  it('opens task diffs and clears the selection when returning to the list', () => {
    useCore.setState({ taskInspectorTab: 'plan', terminalPanelOpen: true })
    showInspectorFile('task', task.id, '/project', '/wt/a.ts')
    expect(useCore.getState()).toMatchObject({
      inspectorOpen: true, taskInspectorTab: 'changes', terminalPanelOpen: false,
      inspectorFile: { kind: 'task', id: task.id, project: '/project', file: '/wt/a.ts' }
    })
    clearInspectorFile()
    expect(useCore.getState()).toMatchObject({ inspectorOpen: true, inspectorFile: null })
    showInspectorFile('task', task.id, '/project', 'b.ts')
    showTaskChanges()
    expect(useCore.getState().inspectorFile).toBeNull()
  })

  it('does not carry file selection to a different owner or chat surface', () => {
    selectTask(task.id)
    showInspectorFile('task', task.id, '/project', 'a.ts')
    selectTask(task.id)
    expect(useCore.getState().inspectorFile?.file).toBe('a.ts')
    selectTask('another')
    expect(useCore.getState().inspectorFile).toBeNull()
    selectConversation(chat.id)
    showInspectorFile('conversation', chat.id, '/project', 'b.ts')
    selectConversation('another')
    expect(useCore.getState().inspectorFile).toBeNull()
    showInspectorFile('conversation', 'another', '/project', 'b.ts')
    selectTask(task.id)
    expect(useCore.getState().inspectorFile).toBeNull()
    showInspectorFile('conversation', chat.id, '/project', 'b.ts')
    showConversationChanges()
    expect(useCore.getState().inspectorFile).toBeNull()
  })
})

describe('overview navigation', () => {
  it('opens on every launch and remembers the range and scroll while visiting a conversation', () => {
    expect(useCore.getState().overviewOpen).toBe(true)
    setOverviewFilter('mine')
    setOverviewScroll(240)
    selectConversation('chat')
    openOverview()
    expect(useCore.getState()).toMatchObject({ overviewOpen: true, overviewFilter: 'mine', overviewScroll: 240 })
    setOverviewFilter(null)
    expect(useCore.getState().overviewScroll).toBe(0)
  })

  it('keeps the stats pane it was left on, from the top', () => {
    expect(useCore.getState().overviewView).toBe('now')
    setOverviewScroll(240)
    setOverviewView('stats')
    expect(useCore.getState()).toMatchObject({ overviewView: 'stats', overviewScroll: 0 })
    selectTask('task')
    openOverview()
    expect(useCore.getState().overviewView).toBe('stats')
  })

  it('opens reservations as a tab of the routines, and the page on the tab it was left on', () => {
    setSchedulesOpen(true)
    expect(useCore.getState()).toMatchObject({ routinesOpen: true, routinesTab: 'schedules', overviewOpen: false })
    openOverview()
    setRoutinesOpen(true)
    expect(useCore.getState()).toMatchObject({ routinesOpen: true, routinesTab: 'schedules' })
    setRoutinesOpen(true, 'routines')
    expect(useCore.getState().routinesTab).toBe('routines')
    setSchedulesOpen(false)
    expect(useCore.getState()).toMatchObject({ routinesOpen: false, overviewOpen: true })
  })

  it('closes every other main page when the aggregate opens', () => {
    useCore.setState({
      selectedId: 'task', selectedConversationId: 'chat', section: 'conversations', conversationDraft: true,
      settingsOpen: true, routinesOpen: true, worktreesOpen: true, inboxOpen: true
    })
    openOverview()
    expect(useCore.getState()).toMatchObject({
      overviewOpen: true, selectedId: null, selectedConversationId: null, section: 'tasks', conversationDraft: false,
      settingsOpen: false, routinesOpen: false, worktreesOpen: false, inboxOpen: false
    })
  })

  it.each([
    ['task', () => selectTask('task')], ['conversation', () => selectConversation('chat')],
    ['draft', openConversationDraft], ['inbox', () => setInboxOpen(true)], ['settings', () => setSettingsOpen(true)],
    ['schedules', () => setSchedulesOpen(true)],
    ['worktrees', () => setWorktreesOpen(true)]
  ])('closes the aggregate when opening %s', (_label, open) => {
    openOverview()
    open()
    expect(useCore.getState().overviewOpen).toBe(false)
  })

  it.each([
    ['task', () => selectTask('task')], ['conversation', () => selectConversation('chat')],
    ['draft', openConversationDraft], ['overview', () => openOverview()],
    ['schedules', () => setSchedulesOpen(true)],
    ['worktrees', () => setWorktreesOpen(true)]
  ])('closes the inbox, a page of its own, when opening %s', (_label, open) => {
    setInboxOpen(true)
    expect(useCore.getState()).toMatchObject({ inboxOpen: true, overviewOpen: false, selectedId: null, selectedConversationId: null })
    open()
    expect(useCore.getState().inboxOpen).toBe(false)
  })

  it.each([
    ['inbox', () => setInboxOpen(true), () => setInboxOpen(false)],
    ['routines', () => setRoutinesOpen(true), () => setRoutinesOpen(false)],
    ['schedules', () => setSchedulesOpen(true), () => setSchedulesOpen(false)],
    ['worktrees', () => setWorktreesOpen(true), () => setWorktreesOpen(false)],
    ['conversation draft', () => openConversationDraft(), closeConversationDraft]
  ])('falls back to the overview when %s closes', (_label, open, close) => {
    selectConversation('chat')
    open()
    close()
    expect(useCore.getState()).toMatchObject({ overviewOpen: true, section: 'tasks', selectedConversationId: null })
  })

  it('goes back to the task board, not the overview, when a task closes', () => {
    useCore.setState({ tasks: { task }, conversations: { chat } })
    selectTask('task')
    selectTask(null)
    expect(useCore.getState()).toMatchObject({ overviewOpen: false, section: 'tasks', selectedId: null })
  })

  it('opens the task chat and changes inspector for review, without resolving any reason', () => {
    useCore.setState({ tasks: { task }, conversations: { chat }, taskInspectorTab: 'plan' })
    const items = actionableItems(useCore.getState())
    const item = items[0]
    if (!item) throw new Error('expected a review item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState()).toMatchObject({ overviewOpen: false, selectedId: task.id, view: 'chat', inspectorOpen: true, taskInspectorTab: 'changes' })
    expect(actionableItems(useCore.getState())).toEqual(items)
  })

  it('opens a review without chat on its details and an approval in its existing chat', () => {
    const withoutChat = { ...task, conversationId: null }
    useCore.setState({ tasks: { task: withoutChat } })
    const review = actionableItems(useCore.getState())[0]
    if (!review) throw new Error('expected a review item')
    openAttentionItem(review)
    expect(useCore.getState().view).toBe('detail')
    const free = { ...chat, taskId: null }
    useCore.setState({ tasks: {}, conversations: { chat: free }, unseen: { chat: true } })
    const item = actionableItems(useCore.getState())[0]
    if (!item) throw new Error('expected an approval item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: 'chat', overviewOpen: false, unseen: {} })
    expect(actionableItems(useCore.getState())).toEqual([item])
  })

  it('does not navigate to a task deleted or finished since its row rendered', () => {
    const item = actionableItems({ tasks: { task }, conversations: {} })[0]
    if (!item) throw new Error('expected a review item')
    openOverview()
    openAttentionItem(item)
    expect(useCore.getState().overviewOpen).toBe(true)
    useCore.setState({ tasks: { task: { ...task, status: 'done' } } })
    openAttentionItem(item)
    expect(useCore.getState().overviewOpen).toBe(true)
  })
})

describe('attention snapshot retry', () => {
  function connect(features = ['task-conversation-summaries']) {
    const sent: Array<{ id: number; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features, close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ rpc, connection: 'connected', conversations: { chat }, attentionSummaryLoading: false, attentionSummaryError: 'previous failure' })
    return { rpc, sent }
  }

  it('keeps the previous data on failure and replaces it after a successful retry', async () => {
    const { rpc, sent } = connect()
    const loading = refreshAttentionSummaries()
    expect(useCore.getState().attentionSummaryLoading).toBe(true)
    await refreshAttentionSummaries()
    expect(sent).toHaveLength(1)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'snapshot failed' } }))
    await loading
    expect(useCore.getState()).toMatchObject({ conversations: { chat }, attentionSummaryError: 'snapshot failed', attentionSummaryLoading: false })
    const retry = refreshAttentionSummaries()
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: [] }))
    await retry
    expect(useCore.getState()).toMatchObject({ conversations: {}, attentionSummaryError: null, attentionSummaryLoading: false, attentionSummaryMode: 'complete' })
  })

  it('does not apply a reply from a connection that has since been replaced', async () => {
    const { rpc, sent } = connect()
    const loading = refreshAttentionSummaries()
    useCore.setState({ rpc: null, connection: 'connecting' })
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: [] }))
    await loading
    expect(useCore.getState().conversations).toEqual({ chat })
  })

  it('keeps loaded task chats on a limited core while refreshing independent summaries', async () => {
    const { rpc, sent } = connect([])
    const loading = refreshAttentionSummaries()
    expect(sent[0]?.params).toEqual({})
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: [] }))
    await loading
    expect(useCore.getState()).toMatchObject({ conversations: { chat }, attentionSummaryMode: 'limited', attentionSummaryLoading: false })
  })
})

describe('new conversation page', () => {
  it('clears copied settings when opening an ordinary draft or an investigation', () => {
    const from = { key: 'copied', title: 'Source', configuration: { agent: 'codex' as const, projectPaths: ['/code/app'], model: 'gpt-6', effort: 'high', permissionMode: 'plan' } }
    openConversationDraft(from.configuration.projectPaths, null, from)
    expect(useCore.getState().conversationDraftFrom).toEqual(from)
    openConversationDraft()
    expect(useCore.getState().conversationDraftFrom).toBeNull()
    openConversationDraft(from.configuration.projectPaths, null, from)
    openConversationDraft(['/code/issue'], { provider: 'github', instance: 'default', key: '1', title: 'Bug', url: 'https://example.com/1', source: 'GitHub' })
    expect(useCore.getState().conversationDraftFrom).toBeNull()
  })

  it('starts with the projects it was opened for, anew each time, and with none otherwise', () => {
    openConversationDraft(['/code/conclave'])
    const first = useCore.getState().conversationDraftProjects
    expect(useCore.getState()).toMatchObject({ conversationDraft: true, conversationDraftProjects: { paths: ['/code/conclave'] } })
    openConversationDraft(['/code/conclave'])
    expect(useCore.getState().conversationDraftProjects).not.toBe(first)
    openConversationDraft()
    expect(useCore.getState().conversationDraftProjects).toBeNull()
  })
})

describe('tasks starting', () => {
  it('marks a task while its start is under way, once however often it is asked', () => {
    setTaskStarting('a', true)
    setTaskStarting('a', true)
    setTaskStarting('b', true)
    expect(useCore.getState().startingTasks).toEqual(['a', 'b'])
    setTaskStarting('a', false)
    expect(useCore.getState().startingTasks).toEqual(['b'])
    setTaskStarting('b', false)
  })
})

describe('opening a task\'s chat while it starts', () => {
  it('shows the chat at once, marked starting, and stays there once it has started', async () => {
    let finish: (value: unknown) => void = () => {}
    const started = openChatWhileStarting('task', () => new Promise((resolve) => { finish = resolve }))
    expect(useCore.getState()).toMatchObject({ selectedId: 'task', view: 'chat', startingTasks: ['task'] })
    finish({ id: 'task' })
    expect(await started).toBe(true)
    expect(useCore.getState()).toMatchObject({ view: 'chat', startingTasks: [] })
  })

  it('goes back to the details when the start fails', async () => {
    expect(await openChatWhileStarting('task', async () => null)).toBe(false)
    expect(useCore.getState()).toMatchObject({ selectedId: 'task', view: 'detail', startingTasks: [] })
  })
})

describe('workbench deletion migration', () => {
  it('reassigns tasks and conversations from a deleted space to default and falls back activeSpaceId', () => {
    const tempSpace = WorkbenchSpace.parse({
      id: 'temp-space', name: 'Temp Space', templateId: 'general', icon: 'layers', color: null,
      defaultAgent: null, agentAccounts: {}, modelProvider: null, sourceBindings: null,
      projectPaths: [], mcpServers: null, privacyBadgeOnly: false, createdAt: 0, updatedAt: 0
    })
    const qaSpace = WorkbenchSpace.parse({ ...tempSpace, id: 'qa-space', name: 'QA Space' })
    const tempTask = Task.parse({ ...task, id: 'temp-task', spaceId: 'temp-space' })
    const qaTask = Task.parse({ ...task, id: 'qa-task', spaceId: 'qa-space' })
    const tempChat: Conversation = { ...chat, id: 'temp-chat', taskId: null, spaceId: 'temp-space' }
    const qaChat: Conversation = { ...chat, id: 'qa-chat', taskId: null, spaceId: 'qa-space' }

    useCore.setState({
      spaces: [FALLBACK_DEFAULT_SPACE, tempSpace, qaSpace],
      tasks: { [tempTask.id]: tempTask, [qaTask.id]: qaTask },
      conversations: { [tempChat.id]: tempChat, [qaChat.id]: qaChat }
    })
    switchSpace('temp-space')
    expect(usePreferences.getState().activeSpaceId).toBe('temp-space')

    applyWorkbenchesChanged([FALLBACK_DEFAULT_SPACE, qaSpace], [])

    const state = useCore.getState()
    expect(state.tasks[tempTask.id]?.spaceId).toBe(FALLBACK_DEFAULT_SPACE.id)
    expect(state.tasks[qaTask.id]?.spaceId).toBe('qa-space')
    expect(state.conversations[tempChat.id]?.spaceId).toBe(FALLBACK_DEFAULT_SPACE.id)
    expect(state.conversations[qaChat.id]?.spaceId).toBe('qa-space')
    expect(usePreferences.getState().activeSpaceId).toBe(FALLBACK_DEFAULT_SPACE.id)
  })
})
