import { expect, it, vi } from 'vitest'
import { type Conversation } from '@conclave/protocol'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { arrangeHistory, conversationHistory, statusBucket } from '../conversation-history'
import { openTabs, selectConversation, selectTabIndex, setLiveGridOpen, switchSpace, useCore } from '../core-store'
import { loadOpenTabs, loadUnseen } from '../line-workspace-storage'
import { ConversationList } from './ConversationList'
import { LineChildBar } from './LineChildBar'
import { LineMonitorGrid } from './LineMonitorGrid'
import { LineTabBar } from './LineTabBar'

const running: Conversation = { ...chat, id: id(11), title: 'Working Line', updatedAt: 20, nodeId: node.id,
  chat: { turn: 'running', doing: { title: 'Inspecting parser', tool: 'Read' } } }
const waiting: Conversation = { ...chat, id: id(12), title: 'Waiting Line', updatedAt: 30, chat: { turn: 'awaiting' } }
const unseen: Conversation = { ...chat, id: id(13), title: 'Finished Line', updatedAt: 25, chat: { turn: 'idle' } }
const idle: Conversation = { ...chat, title: 'Idle Line', updatedAt: 50, chat: { turn: 'idle' } }
const origin = { source: 'conclave://line', externalId: idle.id }

function list(...lines: Conversation[]): Record<string, Conversation> {
  return Object.fromEntries(lines.map(line => [line.id, line]))
}

function storage() {
  const values = new Map<string, string>()
  const local = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) }
  vi.stubGlobal('localStorage', local)
  return local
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
    local.setItem('conclave.unseen', '{bad json')
    expect(loadUnseen()).toEqual({})
  } finally { vi.unstubAllGlobals() }
})

it('monitors active-space Lines in status order, shows requests, stops without opening, and opens a full-width Line', () => {
  seedSpace()
  const { sent, respond } = wire()
  useCore.setState({ conversations: list(idle, unseen, waiting, running, { ...running, id: id(50), title: 'Hidden archived', archivedAt: 1 },
    { ...running, id: id(51), title: 'Private Line', spaceId: 'private' }), unseen: { [unseen.id]: true } })
  setLiveGridOpen(true)
  const html = render(LineMonitorGrid, {})
  expect(controls().filter(node => node.type === 'article').map(node => node.props['data-status'])).toEqual(['running', 'awaiting', 'unread', 'idle'])
  expect(html).toContain('Inspecting parser')
  expect(html).toContain('Bench')
  expect(html).toContain('Needs input')
  expect(html).not.toContain('New conversation')
  expect(html).not.toMatch(/Hidden archived|Private Line/)
  let stopped = false
  dispatch(control('button', 'children', 'Active'), 'onClick')
  beginRender()
  expect(render(LineMonitorGrid, {})).not.toContain('Idle Line')
  const stop = controls().find(({ type, props }) => type === 'button' && Array.isArray(props.children) && props.children.includes('Stop'))
  if (!stop) throw new Error('Missing Stop button')
  dispatch(stop.props, 'onClick', { stopPropagation: () => { stopped = true } })
  expect(stopped).toBe(true)
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.stop', params: { id: running.id } })
  respond('conversations.stop', { ok: true })
  expect(useCore.getState().liveGridOpen).toBe(true)
  dispatch(control('article', 'data-line-card', unseen.id), 'onClick')
  expect(useCore.getState()).toMatchObject({ liveGridOpen: false, selectedConversationId: unseen.id, unseen: {} })
})

it('links the parent to non-archived peer children and shows a Peer tag in the status sidebar', () => {
  seedSpace()
  const child = { ...running, origin }
  const gone = { ...waiting, origin, archivedAt: 5 }
  useCore.setState({ conversations: list(idle, child, gone, unseen, { ...waiting, id: id(50), origin, deletion: { state: 'running' } }) })
  const html = render(LineChildBar, { parentId: idle.id })
  expect(html).toContain('Spawned Lines')
  expect(html).toContain('Bench')
  expect(html).toContain('Working Line')
  expect(html).not.toMatch(/Finished Line|Waiting Line/)
  dispatch(control('button', 'data-child-line', child.id), 'onClick')
  expect(useCore.getState().selectedConversationId).toBe(child.id)
  beginRender()
  const sidebar = render(ConversationList, {})
  expect(sidebar).toContain('>Peer</span>')
  expect(sidebar).not.toContain('Filter by Line status')
  dispatch(control('button', 'children', 'Node'), 'onClick')
  beginRender()
  expect(render(ConversationList, {})).toContain('Filter by Line status')
})

it('keeps tab order through a draft, switching, closing by button or middle click, and storage reload', () => {
  seedSpace()
  storage()
  try {
    useCore.setState({ conversations: list(idle, running, waiting) })
    selectConversation(idle.id)
    selectConversation(running.id)
    selectConversation(waiting.id)
    const tabs = () => openTabs(space.id)
    expect(tabs()).toEqual([idle.id, running.id, waiting.id])
    expect(loadOpenTabs()).toEqual({ [space.id]: tabs() })
    const bar = () => { beginRender(); return render(LineTabBar, { tabs: tabs() }) }
    const html = bar()
    expect(html).toContain('data-status="awaiting"')
    expect(html).not.toContain('line-tab-new')
    beginRender()
    render(ConversationList, {})
    dispatch(control('button', 'data-testid', 'sidebar-new-conversation'), 'onClick')
    expect(useCore.getState().conversationDraft).toBe(true)
    expect(selectTabIndex(1)).toBe(true)
    expect(useCore.getState().selectedConversationId).toBe(running.id)
    bar()
    dispatch(control('button', 'aria-label', 'Close tab: Working Line'), 'onClick')
    expect(useCore.getState().selectedConversationId).toBe(idle.id)
    bar()
    dispatch(control('div', 'data-active', true), 'onAuxClick', { button: 1, preventDefault() {} })
    expect(useCore.getState().selectedConversationId).toBe(waiting.id)
    expect(loadOpenTabs()).toEqual({ [space.id]: [waiting.id] })
    const other = { ...idle, id: id(60), spaceId: 'other' }
    useCore.setState(s => ({ spaces: [...s.spaces, { ...space, id: 'other' }], conversations: list(idle, running, waiting, other) }))
    switchSpace('other')
    selectConversation(other.id)
    expect(loadOpenTabs()).toEqual({ [space.id]: [waiting.id], other: [other.id] })
    switchSpace(space.id)
    useCore.setState({ conversations: list(idle, { ...waiting, archivedAt: 5 }, other) })
    selectConversation(idle.id)
    expect(loadOpenTabs()).toEqual({ [space.id]: [idle.id], other: [other.id] })
    bar()
    dispatch(control('button', 'aria-label', 'Close tab: Idle Line'), 'onClick')
    expect(useCore.getState().selectedConversationId).toBeNull()
    expect(tabs()).toEqual([])
  } finally { vi.unstubAllGlobals() }
})
