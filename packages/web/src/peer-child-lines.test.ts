import { beforeEach, expect, it } from 'vitest'
import { Conversation } from '@conclave/protocol'
import { chat, id, seedSpace, space } from '../test/workbench-fixture'
import { arrangeHistory, conversationHistory, historyByStatus, historyMatches } from './conversation-history'
import { openEmbeddedChild, removeDeletedConversation, selectConversation, setSelectedChild, useCore } from './core-store'
import {
  aggregateLineStatus, aggregateStatusBucket, isEmbeddedPeerChild, peerChildCounts, peerChildrenOf, peerParentId, rootPeerParentId
} from './peer-child-lines'
import { usePreferences } from './preferences'

const PEER = 'conclave://line'

function line(n: number, patch: Partial<Conversation> = {}): Conversation {
  return Conversation.parse({ ...chat, id: id(n), title: `Line ${n}`, updatedAt: n, ...patch })
}

const peerOf = (parentId: string) => ({ source: PEER, externalId: parentId })
const runningTurn = { turn: 'running' as const }
const awaitingTurn = { turn: 'awaiting' as const }
const idleTurn = { turn: 'idle' as const }

function index(...lines: Conversation[]): Record<string, Conversation> {
  return Object.fromEntries(lines.map(each => [each.id, each]))
}

beforeEach(() => seedSpace())

it('attaches a peer child to its parent and rolls a grandchild up to the root', () => {
  const parent = line(1)
  const child = line(2, { origin: peerOf(parent.id) })
  const grandchild = line(3, { origin: peerOf(child.id) })
  const all = index(parent, child, grandchild)
  expect(peerParentId(child, all)).toBe(parent.id)
  expect(peerParentId(grandchild, all)).toBe(child.id)
  expect(rootPeerParentId(grandchild.id, all)).toBe(parent.id)
  expect(rootPeerParentId(child.id, all)).toBe(parent.id)
  expect(rootPeerParentId(parent.id, all)).toBeNull()
  expect(isEmbeddedPeerChild(child, all)).toBe(true)
  expect(isEmbeddedPeerChild(grandchild, all)).toBe(true)
  expect(isEmbeddedPeerChild(parent, all)).toBe(false)
  expect(peerChildrenOf(parent.id, all).map(each => each.id)).toEqual([grandchild.id, child.id])
  // A grandchild rolls all the way up: only the root parent lists it.
  expect(peerChildrenOf(child.id, all)).toEqual([])
  expect(peerChildrenOf(parent.id, index(parent, child))).toEqual([expect.objectContaining({ id: child.id })])
})

it('leaves a Line top level when the parent is another space, itself, missing or not a peer Line', () => {
  const foreignParent = line(10, { spaceId: 'other' })
  const foreignChild = line(11, { origin: peerOf(foreignParent.id) })
  const selfChild = line(12)
  const self = { ...selfChild, origin: { source: PEER, externalId: selfChild.id } }
  const missingParent = line(13, { origin: peerOf(id(99)) })
  const bridged = line(14, { origin: { source: 'https://example.test/thread', externalId: line(15).id } })
  const all = index(foreignParent, foreignChild, selfChild, missingParent, bridged)
  for (const orphan of [foreignChild, self, missingParent, bridged]) {
    expect(peerParentId(orphan, all)).toBeNull()
    expect(rootPeerParentId(orphan.id, all)).toBeNull()
  }
  expect(rootPeerParentId(id(98), all)).toBeNull()
  expect(peerChildrenOf(foreignParent.id, all)).toEqual([])
})

it('guards a cycle of peer parents without hanging or dropping both Lines', () => {
  const left = line(20, { origin: peerOf(id(21)) })
  const right = line(21, { origin: peerOf(id(20)) })
  const all = index(left, right)
  expect(rootPeerParentId(left.id, all)).toBe(right.id)
  expect(rootPeerParentId(right.id, all)).toBe(left.id)
  expect(peerChildrenOf(left.id, all).map(each => each.id)).toEqual([right.id])
  expect(peerChildrenOf(right.id, all).map(each => each.id)).toEqual([left.id])
})

it('keeps a child under an archived parent and promotes it when the parent is gone or deleting', () => {
  const archived = line(30, { archivedAt: 5 })
  const child = line(31, { origin: peerOf(archived.id) })
  const deleting = line(32, { deletion: { state: 'running' } })
  const deletingChild = line(33, { origin: peerOf(deleting.id) })
  const managed = line(34, { workflowManaged: true })
  const managedChild = line(35, { origin: peerOf(managed.id) })
  const all = index(archived, child, deleting, deletingChild, managed, managedChild)
  expect(peerParentId(child, all)).toBe(archived.id)
  expect(isEmbeddedPeerChild(child, all)).toBe(true)
  expect(peerChildrenOf(archived.id, all).map(each => each.id)).toEqual([child.id])
  for (const orphan of [deletingChild, managedChild]) {
    expect(peerParentId(orphan, all)).toBeNull()
    expect(isEmbeddedPeerChild(orphan, all)).toBe(false)
  }
  const withoutParent = index(child)
  expect(peerParentId(child, withoutParent)).toBeNull()
})

it('hides embedded peer children from the Line list while keeping the parent and orphans', () => {
  const parent = line(40)
  const child = line(41, { origin: peerOf(parent.id) })
  const grandchild = line(42, { origin: peerOf(child.id) })
  const orphan = line(43, { origin: peerOf(id(97)) })
  const archivedChild = line(44, { origin: peerOf(parent.id), archivedAt: 7 })
  const all = index(parent, child, grandchild, orphan, archivedChild)
  const entries = conversationHistory(all)
  expect(conversationHistory(all, { includePeerChildren: true }).map(entry => entry.value.id)).toEqual(
    [parent.id, child.id, grandchild.id, orphan.id, archivedChild.id]
  )
  expect(entries.map(entry => entry.value.id)).toEqual([parent.id, orphan.id])
})

it('rolls peer children into the dot and the sidebar bucket of their parent', () => {
  const parent = line(50, { chat: idleTurn })
  const awaiting = line(51, { origin: peerOf(parent.id), chat: awaitingTurn })
  const running = line(52, { origin: peerOf(parent.id), chat: runningTurn })
  const idleChild = line(53, { origin: peerOf(parent.id), chat: idleTurn })
  const children = [awaiting, running, idleChild]
  expect(aggregateLineStatus(parent, children, {})).toBe('awaiting')
  expect(aggregateStatusBucket(parent, children, {})).toBe('running')
  expect(aggregateLineStatus(parent, [idleChild], {})).toBe('idle')
  expect(aggregateStatusBucket(parent, [idleChild], {})).toBe('idle')
  expect(aggregateLineStatus(parent, [idleChild], { [idleChild.id]: true })).toBe('unread')
  expect(aggregateStatusBucket(parent, [awaiting], {})).toBe('unread')
  expect(aggregateStatusBucket({ ...parent, chat: runningTurn }, [awaiting], {})).toBe('running')
  expect(aggregateLineStatus({ ...parent, chat: runningTurn }, [awaiting], {})).toBe('awaiting')
  expect(peerChildCounts(children, { [idleChild.id]: true })).toEqual({ total: 3, running: 1, awaiting: 1, unread: 1 })
  expect(peerChildCounts([], {})).toEqual({ total: 0, running: 0, awaiting: 0, unread: 0 })
})

it('groups and filters a parent by what its peer children are doing', () => {
  const parent = line(60, { chat: idleTurn })
  const child = line(61, { origin: peerOf(parent.id), chat: runningTurn })
  const all = index(parent, child)
  const entries = conversationHistory(all)
  expect(entries.map(entry => entry.value.id)).toEqual([parent.id])
  const now = Date.now()
  expect(historyByStatus(entries, {}, now).running).toEqual([])
  expect(historyByStatus(entries, {}, now, all).running.map(entry => entry.value.id)).toEqual([parent.id])
  expect(arrangeHistory(entries, 'status', 'recent').map(group => group.key)).toEqual(['status:idle'])
  expect(arrangeHistory(entries, 'status', 'recent', [], {}, [], all).map(group => [group.key, group.items.map(entry => entry.value.id)]))
    .toEqual([['status:running', [parent.id]]])
  const unseenChild = line(62, { origin: peerOf(parent.id), chat: idleTurn })
  expect(arrangeHistory(conversationHistory(index(parent, unseenChild)), 'status', 'recent', [], { [unseenChild.id]: true }, [], index(parent, unseenChild))
    .map(group => group.key)).toEqual(['status:unread'])
})

it('finds a parent Line by a peer child title or project', () => {
  const parent = line(70, { projectPaths: ['/repo'] })
  const child = line(71, { origin: peerOf(parent.id), title: 'Indexing docs', projectPaths: ['/projects/cache'] })
  const all = index(parent, child)
  const entry = { kind: 'single', value: parent } as const
  expect(historyMatches(entry, 'indexing', all)).toBe(true)
  expect(historyMatches(entry, 'cache', all)).toBe(true)
  expect(historyMatches(entry, 'indexing')).toBe(false)
  expect(historyMatches(entry, 'unrelated', all)).toBe(false)
  expect(historyMatches(entry, 'repo', all)).toBe(true)
})

it('opens a peer child and remembers its parent as the active Line', () => {
  const parent = line(80)
  const child = line(81, { origin: peerOf(parent.id) })
  useCore.setState({ conversations: index(parent, child), unseen: { [child.id]: true } })
  selectConversation(child.id)
  const state = useCore.getState()
  expect(state.selectedConversationId).toBe(parent.id)
  expect(state.selectedChildByParent[parent.id]).toBe(child.id)
  expect(state.unseen[child.id]).toBeUndefined()
  expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBe(`conversation:${parent.id}`)
  selectConversation(parent.id)
  expect(useCore.getState().selectedConversationId).toBe(parent.id)
  expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBe(`conversation:${parent.id}`)
})

it('validates the child when opening and switching inside a parent Line', () => {
  const parent = line(90)
  const child = line(91, { origin: peerOf(parent.id) })
  const stranger = line(92)
  const managed = line(93, { workflowManaged: true })
  const managedChild = line(94, { origin: peerOf(managed.id) })
  useCore.setState({ conversations: index(parent, child, stranger, managed), unseen: { [child.id]: true } })
  expect(openEmbeddedChild(parent.id, stranger.id)).toBe(true)
  expect(useCore.getState().selectedChildByParent[parent.id]).toBeNull()
  expect(openEmbeddedChild(managed.id, managedChild.id)).toBe(false)
  expect(useCore.getState().selectedConversationId).toBe(parent.id)
  expect(openEmbeddedChild(parent.id, child.id)).toBe(true)
  expect(useCore.getState().selectedChildByParent[parent.id]).toBe(child.id)
  expect(useCore.getState().unseen[child.id]).toBeUndefined()
  setSelectedChild(parent.id, null)
  expect(useCore.getState().selectedChildByParent[parent.id]).toBeNull()
  expect(useCore.getState().selectedConversationId).toBe(parent.id)
})

it.each(['parent', 'child'] as const)('clears the child panel selection when its %s is deleted', (which) => {
  const parent = line(100)
  const child = line(101, { origin: peerOf(parent.id) })
  const otherParent = line(102)
  const otherChild = line(103, { origin: peerOf(otherParent.id) })
  useCore.setState({ conversations: index(parent, child, otherParent, otherChild) })
  openEmbeddedChild(otherParent.id, otherChild.id)
  openEmbeddedChild(parent.id, child.id)
  const deleted = which === 'parent' ? parent : child
  useCore.setState({ unseen: { [deleted.id]: true } })

  removeDeletedConversation(deleted.id)
  expect(useCore.getState().selectedChildByParent).toEqual({ [otherParent.id]: otherChild.id })
  expect(useCore.getState().conversations[deleted.id]).toBeUndefined()
  expect(useCore.getState().unseen[deleted.id]).toBeUndefined()
  expect(useCore.getState().selectedConversationId).toBe(which === 'parent' ? null : parent.id)
  expect(usePreferences.getState().workspaceTabs[space.id]?.active).toBe(which === 'parent' ? null : `conversation:${parent.id}`)
})
