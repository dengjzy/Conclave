import { beforeEach, expect, it, vi } from 'vitest'
import { AgentUsage, Node, USAGE_WINDOW_KINDS, type Conversation } from '@conclave/protocol'
import { isValidElement } from 'react'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { App } from '../App'
import { saveCachedNodeAgents } from '../agent-detection-cache'
import { arrangeHistory, conversationHistory, statusBucket } from '../conversation-history'
import { loadNodeUsage, markAllConversationsRead, openConversationDraft, selectConversation, setSelectedChild, useCore } from '../core-store'
import { loadUnseen } from '../line-workspace-storage'
import { usePreferences } from '../preferences'
import { ConversationDraft } from './ConversationDraft'
import { ConversationList } from './ConversationList'
import { ConversationView } from './ConversationView'
import { setLocale } from '../i18n'
import { setChatPage, useChat } from '../chat-state'
import { LineChildPanel } from './LineChildPanel'
import { UsageBar } from './UsageBar'

vi.mock('react-dom', async (importOriginal) => {
  const dom = await importOriginal<typeof import('react-dom')>()
  return { ...dom, createPortal: (children: unknown) => children }
})

beforeEach(() => {
  if (typeof window === 'undefined') vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
})

const running: Conversation = { ...chat, id: id(11), title: 'Working Line', updatedAt: 20, nodeId: node.id,
  chat: { turn: 'running', doing: { title: 'Inspecting parser', tool: 'Read' } } }
const waiting: Conversation = { ...chat, id: id(12), title: 'Waiting Line', updatedAt: 30, chat: { turn: 'awaiting' } }
const unseen: Conversation = { ...chat, id: id(13), title: 'Finished Line', updatedAt: 25, chat: { turn: 'idle' } }
const idle: Conversation = { ...chat, title: 'Idle Line', updatedAt: 50, chat: { turn: 'idle' } }
const origin = { source: 'conclave://line', externalId: idle.id }
const dell = Node.parse({ ...node, id: 'dell', label: 'Dell', supportsAgentHost: true, transport: { kind: 'core', url: 'http://127.0.0.1:3001' } })
const remoteProject = { nodeId: dell.id, path: '/remote/repo', label: 'Remote repo' }

function list(...lines: Conversation[]): Record<string, Conversation> {
  return Object.fromEntries(lines.map(line => [line.id, line]))
}

function codexQuota(usedPercent: number) {
  return AgentUsage.parse({
    agent: 'codex', status: 'ok', plan: null, error: null, updatedAt: Date.now(),
    windows: [{ kind: 'weekly', model: null, usedPercent, windowMinutes: 7 * 24 * 60, resetsAt: null }]
  })
}

function storage() {
  const values = new Map<string, string>()
  const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) }
  vi.stubGlobal('localStorage', local)
  return local
}

function sidebar() {
  beginRender()
  return render(ConversationList, {})
}

function customize() {
  return control('button', 'data-testid', 'sidebar-customize')
}

function openCustomize() {
  dispatch(customize(), 'onClick', { currentTarget: { getBoundingClientRect: () => ({ right: 320, bottom: 32 }) } })
  return sidebar()
}

function menuButton(label: string, role = 'menuitem') {
  const found = controls().find(({ type, props }) => type === 'button' && props.role === role &&
    Array.isArray(props.children) && props.children.some(child => isValidElement<{ children: unknown }>(child) && child.props.children === label))
  if (!found) throw new Error(`Missing ${role} with label ${label}`)
  return found.props
}

it('buckets pinned, running, waiting or unseen, and idle Lines in order without empty groups', () => {
  const pinned = { ...idle, id: id(40), pinnedAt: 42 }
  const groups = arrangeHistory(conversationHistory(list(idle, unseen, waiting, pinned, running)), 'status', 'recent', [], { [unseen.id]: true })
  expect(groups.map(({ label, rank, items }) => [label, rank, items.map(x => x.value.id)])).toEqual([
    ['Pinned', -1, [pinned.id]], ['Running', 0, [running.id]], ['Unread', 1, [waiting.id, unseen.id]], ['Idle', 2, [idle.id]]
  ])
  expect(arrangeHistory(conversationHistory(list(idle)), 'status', 'recent').map(group => group.key)).toEqual(['status:idle'])
  expect(statusBucket({ ...running, nodeOffline: true }, false)).toBe('idle')
  expect(statusBucket({ ...waiting, nodeOffline: true }, true)).toBe('unread')
  expect(statusBucket({ ...idle, sessionId: null, lastExit: { at: 1, code: 1 } }, false)).toBe('unread')
  expect(statusBucket(running, true)).toBe('running')
})

it('groups Lines by full project path and execution node and attaches matching registered projects', () => {
  const local = { ...idle, projectPaths: [remoteProject.path] }
  const remote = { ...running, nodeId: dell.id, projectPaths: [remoteProject.path] }
  const otherPath = { ...waiting, nodeId: dell.id, projectPaths: ['/other/repo'] }
  const noProject = { ...unseen, projectPaths: [] }
  const groups = arrangeHistory(conversationHistory(list(local, remote, otherPath, noProject)), 'project', 'recent', [dell], {}, [remoteProject])
  expect(groups).toHaveLength(4)
  expect(groups.find(group => group.key === `local:${remoteProject.path}`)).toMatchObject({ nodeId: 'local', items: [{ value: { id: local.id } }] })
  expect(groups.find(group => group.key === `${dell.id}:${remoteProject.path}`)).toMatchObject({
    nodeId: dell.id, registeredProject: remoteProject, items: [{ value: { id: remote.id } }]
  })
  expect(groups.find(group => group.key === `${dell.id}:/other/repo`)?.items.map(entry => entry.value.id)).toEqual([otherPath.id])
  expect(groups.at(-1)).toMatchObject({ rank: 1, items: [{ value: { id: noProject.id } }] })
})

it('writes the newest 200 unread ids, hydrates them, and clears opened Lines from storage', () => {
  seedSpace()
  const local = storage()
  try {
    const changes = Object.fromEntries(Array.from({ length: 210 }, (_, n) => [id(n + 100), true as const]))
    useCore.setState({ unseen: { ...changes, [chat.id]: true } })
    const hydrated = loadUnseen()
    expect(Object.keys(hydrated)).toHaveLength(200)
    expect(hydrated[id(100)]).toBeUndefined()
    expect(hydrated[chat.id]).toBe(true)
    selectConversation(chat.id)
    expect(loadUnseen()[chat.id]).toBeUndefined()
    expect(loadUnseen()[id(309)]).toBe(true)
    markAllConversationsRead()
    expect(loadUnseen()).toEqual({})
    local.setItem('conclave.unseen', '{bad json')
    expect(loadUnseen()).toEqual({})
  } finally { vi.unstubAllGlobals() }
})

it('labels child rail items and shows dots only for running, waiting and unread children', () => {
  seedSpace()
  const activeChild = { ...idle, id: id(14), origin, title: 'Idle child' }
  const worker = { ...running, projectPaths: ['/work/full-project'] }
  const children = [worker, waiting, unseen].map(child => ({ ...child, origin })).concat(activeChild)
  useCore.setState({ conversations: list(idle, ...children), unseen: { [unseen.id]: true } })
  setSelectedChild(idle.id, activeChild.id)
  const view = () => {
    beginRender()
    return render(LineChildPanel, { parent: idle, blocks: [], children, activeChild, ratio: 0.5, onRatioChange: () => {} })
  }
  const html = view()
  expect(html).toContain('<nav class="line-child-rail" data-testid="line-child-rail" aria-label="Switch child line">')
  const item = (child: Conversation) => control('button', 'data-child-line', child.id)
  expect(item(worker)).toMatchObject({ type: 'button', 'aria-label': 'Claude Code · Working Line' })
  for (const child of children) expect(item(child).title).toBeUndefined()
  expect(item(activeChild)['aria-current']).toBe('true')
  expect(item(worker)['aria-current']).toBeUndefined()
  const dots = controls().filter(({ props }) => props.className === 'line-child-rail-dot')
  expect(dots.map(({ props }) => props['data-status'])).toEqual(['running', 'awaiting', 'unread'])
  expect(dots.every(({ props }) => props['aria-hidden'] === 'true')).toBe(true)
})

it('shows the full child preview on hover and focus and dismisses it on leave, blur, scroll or selection', () => {
  seedSpace()
  vi.stubGlobal('document', { body: {} })
  try {
    const worker = { ...running, title: 'Inspecting the full parser and reporting back', projectPaths: ['/work/full-project'] }
    const view = () => {
      beginRender()
      return render(LineChildPanel, { parent: idle, blocks: [], children: [worker, waiting], activeChild: waiting, ratio: 0.5, onRatioChange: () => {} })
    }
    const item = () => control('button', 'data-child-line', worker.id)
    const anchor = { currentTarget: { getBoundingClientRect: () => ({ left: 32, bottom: 68, width: 32 }) } }
    const tooltip = () => control('div', 'data-testid', 'line-child-rail-tooltip')
    expect(view()).not.toContain('line-child-rail-tooltip')
    const events = [['onMouseEnter', 'onMouseLeave'], ['onFocus', 'onBlur'], ['onMouseEnter', 'onScroll'], ['onFocus', 'onClick']] as const
    for (const [show, hide] of events) {
      dispatch(item(), show, anchor)
      const shown = view()
      expect(shown).toContain(worker.title)
      expect(shown).toContain('Claude Code · Bench · full-project · Running')
      expect(tooltip()).toMatchObject({ role: 'tooltip', style: { top: 74 } })
      expect(item()['aria-describedby']).toBe(tooltip().id)
      dispatch(hide === 'onScroll' ? control('nav', 'data-testid', 'line-child-rail') : item(), hide)
      expect(view()).not.toContain('line-child-rail-tooltip')
      expect(item()['aria-describedby']).toBeUndefined()
    }
  } finally { vi.unstubAllGlobals() }
})

it('lists only the parent, rolls up child status and finds the parent by child title or project', () => {
  seedSpace()
  const child = { ...running, origin, projectPaths: ['/child-project'] }
  const gone = { ...waiting, origin, archivedAt: 5 }
  const deleting = { ...waiting, id: id(50), origin, deletion: { state: 'running' as const } }
  const outside = { ...waiting, id: id(51), origin, spaceId: 'private' }
  useCore.setState({ conversations: list(idle, child, gone, deleting, outside, unseen), unseen: { [child.id]: true } })
  setLocale('zh-CN')
  const chinese = sidebar()
  expect(chinese).toContain('data-testid="line-row-children">子线 1</span>')
  setLocale('en')
  const main = sidebar()
  expect(main).toContain('aria-label="Running"')
  expect(main).toContain('line-row-status"><span class="line-running-dots"')
  expect(main).toContain('Idle Line')
  expect(main).not.toMatch(/Working Line|Waiting Line|Filter by session status/)

  const awaiting = { ...child, chat: waiting.chat }
  useCore.setState({ conversations: list(idle, awaiting, unseen) })
  const waitingSidebar = sidebar()
  expect(waitingSidebar).toContain('aria-label="Unread"')
  expect(waitingSidebar).toContain('data-status="awaiting"')
  vi.stubGlobal('document', { activeElement: null, body: {} })
  try {
    openCustomize()
    dispatch(menuButton('Advanced'), 'onClick')
    sidebar()
    dispatch(menuButton('Filters'), 'onClick')
    sidebar()
    dispatch(menuButton('Waiting', 'menuitemradio'), 'onClick')
    expect(sidebar()).toContain('Idle Line')
    expect(sidebar()).not.toContain('Finished Line')
    dispatch(control('button', 'aria-label', 'Clear filter'), 'onClick')
  } finally { vi.unstubAllGlobals() }
  sidebar()
  dispatch(control('button', 'aria-label', 'Search conversations'), 'onClick')
  for (const value of [child.title, 'child-project']) {
    sidebar()
    dispatch(control('input', 'aria-label', 'Search conversations'), 'onChange', { target: { value } })
    expect(sidebar()).toContain('Idle Line')
    expect(controls().filter(({ props }) => props['data-conversation-id']).map(({ props }) => props['data-conversation-id'])).toEqual([idle.id])
  }
})

it('omits the rail for a single child and stops it without leaving the parent chat', () => {
  seedSpace()
  const { sent, respond } = wire()
  const child = { ...running, origin, projectPaths: ['/child-project'] }
  useCore.setState({ conversations: list(idle, child) })
  selectConversation(idle.id)
  setSelectedChild(idle.id, child.id)
  const html = render(LineChildPanel, { parent: idle, blocks: [], children: [child], activeChild: child, ratio: 0.5, onRatioChange: () => {} })
  expect(html).toContain(`data-child-panel="${child.id}"`)
  expect(html).toContain('class="line-child-main"')
  expect(html).not.toContain('line-child-rail')
  dispatch(control('button', 'children', 'Stop'), 'onClick')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.stop', params: { id: child.id } })
  respond('conversations.stop', { ok: true })
  expect(useCore.getState()).toMatchObject({ selectedConversationId: idle.id, selectedChildByParent: { [idle.id]: child.id } })
})

it('opens the chat inside the parent, switches children in one click, and keeps the parent inspector separate', () => {
  seedSpace()
  const child = { ...running, origin, createdAt: 25, projectPaths: ['/child-project'] }
  const second = { ...waiting, origin, createdAt: 5 }
  useCore.setState({ conversations: list(idle, child, second), unseen: { [second.id]: true } })
  selectConversation(idle.id)
  setChatPage(idle.id, { before: 'earlier', items: [{ kind: 'user', id: 'later', stageId: 'stage', revision: 1, text: 'Delegate the current turn', images: [], at: 20 }] })
  setChatPage(child.id, { before: null, items: [{ kind: 'assistant', id: 'reply', stageId: 'stage', revision: 1, text: 'A reply from the child', streaming: true, at: 20 }] })
  const view = () => { beginRender({ fresh: true }); return render(ConversationView, { id: idle.id }) }
  const toggle = () => control('button', 'data-testid', 'line-children-toggle')
  try {
    setLocale('zh-CN')
    expect(view()).toContain('子线 (2)')
    setLocale('en')
    const closed = view()
    expect(closed).toContain('Child lines (2)')
    expect(closed).not.toMatch(/line-child-bar|data-child-panel/)
    expect(toggle()['aria-pressed']).toBe(false)
    // Both children read inside the parent's chat, whether the panel is open or not.
    expect(closed).toContain('data-testid="inline-peer-children"')
    expect(closed).toContain(`data-inline-child="${child.id}"`)
    expect(closed).toContain(`data-inline-child="${second.id}"`)
    dispatch(control('button', 'aria-label', 'Inspector'), 'onClick')
    expect(view()).toContain('aria-label="Conversation inspector"')
    dispatch(toggle(), 'onClick')
    const opened = view()
    expect(opened).toContain(`data-child-panel="${second.id}"`)
    expect(opened.indexOf('data-testid="line-child-rail"')).toBeLessThan(opened.indexOf('class="line-child-header"'))
    const order = (markup: string, attribute: string) => [...markup.matchAll(new RegExp(`${attribute}="([^"]+)"`, 'g'))].map(match => match[1])
    expect(order(opened, 'data-inline-child')).toEqual([child.id, second.id])
    expect(order(opened, 'data-child-line')).toEqual(order(opened, 'data-inline-child'))
    setChatPage(idle.id, { before: null, items: [
      { kind: 'user', id: 'earlier', stageId: 'stage', revision: 1, text: 'Delegate the first turn', images: [], at: 1 },
      { kind: 'user', id: 'later', stageId: 'stage', revision: 1, text: 'Delegate the current turn', images: [], at: 20 }
    ] })
    const expanded = view()
    expect(order(expanded, 'data-inline-child')).toEqual([second.id, child.id])
    expect(order(expanded, 'data-child-line')).toEqual(order(expanded, 'data-inline-child'))
    expect(useCore.getState()).toMatchObject({ conversationInspectorOpen: false, unseen: {}, selectedChildByParent: { [idle.id]: second.id } })
    expect(toggle()['aria-pressed']).toBe(true)
    const railItem = (id: string) => control('button', 'data-child-line', id)
    expect(railItem(second.id)['aria-current']).toBe('true')
    dispatch(railItem(child.id), 'onClick')
    const switched = view()
    expect(switched).toContain(`data-child-panel="${child.id}"`)
    expect(switched).toContain('A reply from the child')
    expect(switched).toContain('child-project')
    expect(switched).toContain('Bench')
    expect(railItem(child.id)['aria-current']).toBe('true')
    expect(railItem(second.id)['aria-current']).toBeUndefined()
    expect(controls().filter(({ props }) => props.className === 'line-child-rail-item')).toHaveLength(2)
    expect(useCore.getState().selectedChildByParent[idle.id]).toBe(child.id)
    expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBe(`conversation:${idle.id}`)
    dispatch(control('button', 'aria-label', 'Inspector'), 'onClick')
    expect(view()).not.toContain('data-child-panel')
    expect(useCore.getState().selectedChildByParent[idle.id]).toBeNull()
    dispatch(toggle(), 'onClick')
    useCore.setState({ conversations: list(idle, child, { ...second, archivedAt: 5 }) })
    expect(view()).not.toContain('data-child-panel')
    expect(view()).toContain('Child lines (1)')
    dispatch(toggle(), 'onClick')
    useCore.setState({ conversations: list(idle) })
    expect(view()).not.toMatch(/data-child-panel|line-children-toggle/)
  } finally { useChat.setState({}, true) }
})

it('replaces inline controls with Customize Sidebar for grouping and archived visibility', () => {
  seedSpace()
  vi.stubGlobal('document', { activeElement: null, body: {} })
  try {
    const archived = { ...idle, id: id(14), title: 'Archived Line', archivedAt: 1 }
    useCore.setState({ conversations: list(idle, running, archived) })
    const defaults = sidebar()
    expect(defaults).toContain('</header><div id="sidebar-conversations"')
    expect(defaults).not.toMatch(/radiogroup|line-list-controls|line-filter-chips|Archived Line/)
    expect(customize()).toMatchObject({ 'aria-label': 'Customize Sidebar', 'aria-expanded': false })
    expect(customize()['data-active']).toBeUndefined()
    expect(openCustomize()).toContain('role="menu" aria-label="Customize Sidebar"')
    dispatch(menuButton('Group by'), 'onClick')
    const groups = sidebar()
    expect(groups).toMatch(/role="menuitemradio" aria-checked="true"[^>]*><span[^>]*>Run status<.*>Project<.*>Nodes<.*>Agent<.*>No grouping</)
    dispatch(menuButton('Nodes', 'menuitemradio'), 'onClick')
    const byNode = sidebar()
    expect(usePreferences.getState().conversationGroup).toBe('node')
    expect(byNode).toContain('class="conversation-group" aria-label="Bench"')
    expect(byNode).toContain('</header><div id="sidebar-conversations"')
    expect(openCustomize()).toContain('class="menu-item-path">1</span><span class="menu-switch"')
    dispatch(menuButton('Group by'), 'onMouseEnter')
    sidebar()
    expect(menuButton('Group by')['aria-expanded']).toBe(true)
    const showArchived = () => menuButton('Show Archived', 'menuitemcheckbox')
    expect(showArchived()['aria-checked']).toBe(false)
    dispatch(showArchived(), 'onMouseEnter')
    sidebar()
    expect(menuButton('Group by')['aria-expanded']).toBe(false)
    dispatch(showArchived(), 'onClick')
    expect(sidebar()).toContain('Archived Line')
    expect(showArchived()['aria-checked']).toBe(true)
    expect(customize()['data-active']).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

it('opens New Project and SSH Host from the sidebar project menu', () => {
  seedSpace()
  vi.stubGlobal('document', { activeElement: null, body: {} })
  try {
    const projectButton = () => control('button', 'data-testid', 'sidebar-create-project')
    const openProjectMenu = () => {
      dispatch(projectButton(), 'onClick', { currentTarget: { getBoundingClientRect: () => ({ right: 294, bottom: 32 }) } })
      return sidebar()
    }
    sidebar()
    expect(projectButton()).toMatchObject({ 'aria-label': 'Create New Project', 'aria-haspopup': 'menu', 'aria-expanded': false })
    const menu = openProjectMenu()
    expect(menu).toContain('role="menu" aria-label="Create New Project"')
    expect(menu).toContain('>New Project</span>')
    expect(menu).toContain('>SSH Host...</span>')
    expect(projectButton()['aria-expanded']).toBe(true)
    dispatch(menuButton('New Project'), 'onClick')
    const withDialog = sidebar()
    expect(withDialog).toContain('class="modal create-project-modal"')
    expect(withDialog).toContain('>Create Project</h2>')
    expect(projectButton()['aria-expanded']).toBe(false)
    dispatch(control('button', 'aria-label', 'Close'), 'onClick')
    expect(sidebar()).not.toContain('class="modal create-project-modal"')
    openProjectMenu()
    useCore.setState({ settingsOpen: true })
    dispatch(menuButton('SSH Host...'), 'onClick')
    expect(useCore.getState()).toMatchObject({ section: 'nodes', settingsOpen: false, connectNodePrompt: true })
    expect(sidebar()).not.toContain('role="menu" aria-label="Create New Project"')
  } finally { vi.unstubAllGlobals() }
})

it('shows collapsible registered projects below status groups and opens a project draft on its node', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, projectPaths: ['/local/repo'], projects: [remoteProject] }], nodes: [node, dell] })
  const initial = sidebar()
  expect(initial).toMatch(/aria-label="Idle".*class="sidebar-projects-section" data-testid="sidebar-projects" aria-label="Projects"/)
  expect(initial).toContain('Projects<span class="count">2</span>')
  expect(initial).toContain('title="/local/repo"')
  expect(initial).toContain('class="node-badge line-project-node-badge">Dell</span>')
  const toggleProjects = () => control('button', 'aria-controls', 'sidebar-project-list')
  dispatch(toggleProjects(), 'onClick')
  expect(sidebar()).not.toContain('sidebar-project-row')
  expect(toggleProjects()['aria-expanded']).toBe(false)
  dispatch(toggleProjects(), 'onClick')
  sidebar()
  dispatch(control('button', 'title', remoteProject.path), 'onClick')
  expect(useCore.getState()).toMatchObject({ conversationDraftProjects: { paths: [remoteProject.path] }, conversationDraftTarget: { nodeId: dell.id } })
  dispatch(control('button', 'aria-label', 'New conversation in repo'), 'onClick')
  expect(useCore.getState()).toMatchObject({ conversationDraftProjects: { paths: ['/local/repo'] }, conversationDraftTarget: { nodeId: 'local' } })
  dispatch(control('button', 'aria-label', 'Search conversations'), 'onClick')
  sidebar()
  dispatch(control('input', 'aria-label', 'Search conversations'), 'onChange', { target: { value: 'side chat' } })
  expect(sidebar()).not.toContain('data-testid="sidebar-projects"')
})

it('shows a registered remote project with zero Lines in project grouping and removes it from the space', async () => {
  seedSpace()
  const withProject = { ...space, projects: [remoteProject] }
  useCore.setState({ spaces: [withProject], nodes: [node, dell], conversations: {} })
  usePreferences.setState({ conversationGroup: 'project' })
  const client = wire()
  const grouped = sidebar()
  expect(grouped).not.toContain('data-testid="sidebar-projects"')
  expect(grouped).toMatch(/aria-label="Remote repo".*class="node-badge line-project-node-badge">Dell<\/span><span class="count">0<\/span>/)
  expect(grouped).toContain('<p class="sidebar-project-empty muted">No sessions yet</p>')
  dispatch(control('button', 'aria-label', 'New conversation in Remote repo'), 'onClick')
  expect(useCore.getState()).toMatchObject({ conversationDraftProjects: { paths: [remoteProject.path] }, conversationDraftTarget: { nodeId: dell.id } })
  const remove = control('button', 'aria-label', 'Remove project from sidebar')
  expect(remove.className).toBe('icon-button conversation-group-remove')
  dispatch(remove, 'onClick')
  expect(client.sent.find(frame => frame.method === 'workbenchesV2.save')?.params).toMatchObject({ id: space.id, projects: [], projectPaths: [] })
  client.respond('workbenchesV2.save', { ...space, updatedAt: 2 })
  await vi.waitFor(() => expect(sidebar()).not.toContain('aria-label="Remote repo"'))
})

it('filters Lines and registered projects by the selected or current default node from Customize Sidebar', () => {
  seedSpace()
  vi.stubGlobal('document', { activeElement: null, body: {} })
  try {
    const outside = { ...dell, id: 'outside', label: 'Other space node', allowedSpaces: ['other'] }
    const withProjects = { ...space, defaultNodeId: dell.id, projectPaths: ['/local/repo'], projects: [remoteProject] }
    useCore.setState({ spaces: [withProjects], nodes: [dell, outside], conversations: list(idle, { ...running, nodeId: dell.id }) })
    const advanced = () => menuButton('Advanced')
    const openAdvanced = () => {
      openCustomize()
      if (!advanced()['aria-expanded']) {
        dispatch(advanced(), 'onClick')
        sidebar()
      }
    }
    sidebar()
    openAdvanced()
    dispatch(menuButton('Node filter'), 'onClick')
    expect(sidebar()).not.toContain('Other space node')
    expect(menuButton('All nodes', 'menuitemradio')['aria-checked']).toBe(true)
    dispatch(menuButton('Current default (Dell)', 'menuitemradio'), 'onClick')
    const remote = sidebar()
    expect(remote).toContain('Working Line')
    expect(remote).toContain('title="/remote/repo"')
    expect(remote).not.toMatch(/Idle Line|title="\/local\/repo"/)
    expect(customize()['data-active']).toBe(true)

    useCore.setState({ spaces: [{ ...withProjects, defaultNodeId: 'local' }] })
    const local = sidebar()
    expect(local).toContain('Idle Line')
    expect(local).toContain('title="/local/repo"')
    expect(local).not.toMatch(/Working Line|title="\/remote\/repo"/)

    openAdvanced()
    dispatch(menuButton('Node filter'), 'onClick')
    sidebar()
    dispatch(menuButton('Dell', 'menuitemradio'), 'onClick')
    expect(sidebar()).toContain('Working Line')
    openAdvanced()
    dispatch(menuButton('Filters'), 'onClick')
    sidebar()
    dispatch(menuButton('Running', 'menuitemradio'), 'onClick')
    expect(sidebar().match(/class="line-active-filter"/g)).toHaveLength(2)
    dispatch(control('button', 'aria-label', 'Clear filter (Node filter)'), 'onClick')
    expect(sidebar().match(/class="line-active-filter"/g)).toHaveLength(1)
    expect(customize()['data-active']).toBe(true)
    dispatch(control('button', 'aria-label', 'Clear filter'), 'onClick')
    expect(sidebar()).toContain('Idle Line')
    expect(customize()['data-active']).toBeUndefined()
  } finally { vi.unstubAllGlobals() }
})

it('shows no draft hint when starting a fresh Line', () => {
  seedSpace()
  openConversationDraft([])
  const draft = render(ConversationDraft, {})
  expect(draft).not.toContain('chat-draft-hint')
  expect(draft).not.toMatch(/Sending the first message creates the conversation and starts (the )?Agent\./i)
})

it('shows the hint when reusing another Line configuration', () => {
  seedSpace()
  openConversationDraft(['/repo'], {
    key: 'reuse-line', title: idle.title,
    configuration: { agent: 'claude', projectPaths: ['/repo'], permissionMode: null, model: null, effort: null }
  })
  expect(render(ConversationDraft, {})).toContain('<p class="chat-draft-hint muted">Using the configuration of “Idle Line” with a fresh conversation context.</p>')
})

it('shows the selected remote node’s cached Agent cards and usage as soon as the cache is available', () => {
  seedSpace()
  storage()
  try {
    wire(['core-node-federation', 'node-connection-test', 'usage-limit'])
    useCore.setState({
      nodes: [dell], usage: { codex: codexQuota(12) }, remoteUsageByNode: { [dell.id]: { codex: codexQuota(72) } }
    })
    openConversationDraft([remoteProject.path], null, dell.id)
    const cold = render(ConversationDraft, {})
    expect(cold).toContain('aria-busy="true" aria-label="Checking available Agents…"')
    expect(controls().filter(({ props }) => props.className === 'chat-draft-agent-skeleton')).toHaveLength(5)
    expect(cold).not.toContain('class="chat-draft-agent"')

    saveCachedNodeAgents('local', ['claude'])
    saveCachedNodeAgents(dell.id, ['codex'])
    beginRender()
    const cached = render(ConversationDraft, {})
    expect(cached).not.toContain('chat-draft-agent-skeleton')
    expect(controls().filter(({ props }) => props.className === 'chat-draft-agent')).toHaveLength(1)
    expect(control('button', 'className', 'chat-draft-agent')['aria-checked']).toBe(true)
    expect(cached).toMatch(/<span>Codex<\/span><span class="agent-quota"[^>]+>[^<]*72% used<\/span>/)
    expect(cached).not.toContain('12% used')
  } finally { vi.unstubAllGlobals() }
})

it('uses the online default node’s quotas and refresh target, then falls back to local usage offline', async () => {
  seedSpace()
  vi.stubGlobal('document', { body: {} })
  vi.stubGlobal('window', { innerWidth: 1024, innerHeight: 768 })
  try {
    const client = wire(['core-node-federation', 'usage-limit'])
    useCore.setState({ spaces: [{ ...space, defaultNodeId: dell.id }], nodes: [dell], usage: { codex: codexQuota(12) } })
    const params = { nodeId: dell.id, spaceId: space.id, windowKinds: [...USAGE_WINDOW_KINDS] }
    const bar = () => { beginRender(); return render(UsageBar, {}) }
    expect(bar()).toMatch(/class="usage-node-tag" title="Dell">Dell<\/span><span class="statusbar-hint"/)
    const pending = loadNodeUsage(dell.id, space.id)
    expect(client.sent.at(-1)).toMatchObject({ method: 'usage.list', params })
    const remote = codexQuota(72)
    client.respond('usage.list', [remote])
    await pending
    expect(useCore.getState().remoteAccountUsageByNode[dell.id]).toEqual([remote])
    expect(bar()).toMatch(/class="usage-node-tag" title="Dell">Dell<\/span><button.*72%/)
    const segment = () => control('button', 'className', 'usage-segment')
    dispatch(segment(), 'onClick', { currentTarget: { getBoundingClientRect: () => ({ top: 740, left: 40 }) } })
    expect(bar()).toContain('72% used')
    dispatch(control('button', 'className', 'link-button usage-card-refresh'), 'onClick')
    expect(client.sent.at(-1)).toMatchObject({ method: 'usage.refresh', params })
    client.respond('usage.refresh', [codexQuota(64)])
    await vi.waitFor(() => expect(bar()).toContain('64% used'))
    dispatch(segment(), 'onClick')

    useCore.setState({ nodes: [{ ...dell, status: 'offline' }] })
    const local = bar()
    expect(local).toContain('12%')
    expect(local).not.toMatch(/usage-node-tag|64%/)
  } finally { vi.unstubAllGlobals() }
})

it('filters the status-grouped sidebar from Advanced and clears unread markers only in the active space', () => {
  seedSpace()
  storage()
  vi.stubGlobal('document', { activeElement: null, body: {} })
  try {
    const other = { ...idle, id: id(15), title: 'Private Line', spaceId: 'other' }
    useCore.setState({ conversations: list(idle, running, waiting, unseen, other), unseen: { [unseen.id]: true, [other.id]: true } })
    sidebar()
    expect(openCustomize()).not.toMatch(/>Filters<|>Density<|>Mark All as Read</)
    const advanced = () => menuButton('Advanced')
    expect(advanced()['aria-expanded']).toBe(false)
    dispatch(advanced(), 'onClick')
    const expanded = sidebar()
    expect(advanced()['aria-expanded']).toBe(true)
    expect(expanded).toContain('>Density<')
    dispatch(menuButton('Filters'), 'onClick')
    sidebar()
    expect(menuButton('All', 'menuitemradio')['aria-checked']).toBe(true)
    dispatch(menuButton('Waiting', 'menuitemradio'), 'onClick')
    const filtered = sidebar()
    expect(filtered).toMatch(/class="line-active-filter"><span>Waiting<\/span><span class="count">1<\/span>/)
    expect(filtered).toContain('Waiting Line')
    expect(filtered).not.toMatch(/Working Line|Idle Line|Finished Line/)
    expect(customize()['data-active']).toBe(true)
    dispatch(control('button', 'aria-label', 'Clear filter'), 'onClick')
    const cleared = sidebar()
    expect(cleared).toContain('Finished Line')
    expect(cleared).toContain('</header><div id="sidebar-conversations"')
    expect(customize()['data-active']).toBeUndefined()
    openCustomize()
    if (!advanced()['aria-expanded']) {
      dispatch(advanced(), 'onClick')
      sidebar()
    }
    const markRead = () => menuButton('Mark All as Read')
    expect(markRead().disabled).toBe(false)
    dispatch(markRead(), 'onClick')
    expect(sidebar()).not.toContain('role="menu" aria-label="Customize Sidebar"')
    expect(useCore.getState().unseen).toEqual({ [other.id]: true })
    expect(loadUnseen()).toEqual({ [other.id]: true })
    openCustomize()
    if (!advanced()['aria-expanded']) {
      dispatch(advanced(), 'onClick')
      sidebar()
    }
    expect(markRead().disabled).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

it('closes the active Line without selecting another or remembering it as active', () => {
  seedSpace()
  useCore.setState({ conversations: list(idle, waiting) })
  selectConversation(waiting.id)
  selectConversation(idle.id)
  beginRender()
  expect(render(App, {})).toMatch(/class="[^"]*conversation-title"[^>]*>Idle Line/)
  expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBe(`conversation:${idle.id}`)
  dispatch(control('button', 'aria-label', 'Close'), 'onClick')
  expect(useCore.getState()).toMatchObject({ selectedConversationId: null, conversationDraft: false, conversations: list(idle, waiting) })
  expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBeNull()
})

it('renders Lines without a tab bar and moves New conversation to the TopBar only with the sidebar collapsed', () => {
  seedSpace()
  selectConversation(chat.id)
  const app = () => { beginRender({ fresh: true }); return render(App, {}) }
  const expanded = app()
  expect(expanded).toContain('data-testid="sidebar-new-conversation"')
  expect(expanded).not.toMatch(/line-tab-bar|topbar-new-conversation/)
  usePreferences.setState({ sidebarHidden: true })
  const collapsed = app()
  expect(collapsed).not.toContain('line-tab-bar')
  expect(collapsed).toContain('data-testid="topbar-new-conversation"')
  const add = control('button', 'data-testid', 'topbar-new-conversation')
  expect(add).toMatchObject({ className: 'icon-button', 'aria-label': 'New conversation' })
  expect(add.title).toMatch(/^New conversation \((⌘|Ctrl\+)N\)$/)
  dispatch(add, 'onClick')
  expect(useCore.getState()).toMatchObject({ selectedConversationId: null, conversationDraft: true })
  expect(app()).toContain('aria-label="First message"')
  for (const patch of [{ section: 'map' as const }, { section: 'nodes' as const }, { section: 'conversations' as const, settingsOpen: true }]) {
    useCore.setState(patch)
    expect(app()).not.toMatch(/topbar-new-conversation|sidebar-new-conversation/)
  }
})
