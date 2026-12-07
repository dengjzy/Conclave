import { expect, it } from 'vitest'
import { chat, id, node } from '../test/workbench-fixture'
import { arrangeHistory, conversationHistory, historyByStatus, LINE_FILTERS, toggleLineFilter } from './conversation-history'

it('counts active, waiting, recent idle and unread Lines without double counting', () => {
  const now = 2 * 24 * 60 * 60 * 1000
  const rows = conversationHistory({
    running: { ...chat, chat: { turn: 'running' } },
    starting: { ...chat, id: id(21), starting: true, sessionId: null },
    waiting: { ...chat, id: id(22), chat: { turn: 'awaiting' } },
    async: { ...chat, id: id(23), chat: { turn: 'idle', request: { requestId: 'a', kind: 'question', tool: null, title: 'Continue?', decisions: [], open: 1, async: true } } },
    recent: { ...chat, id: id(24), chat: { turn: 'idle' }, updatedAt: now - 100 },
    unread: { ...chat, id: id(25), sessionId: null },
    old: { ...chat, id: id(26), chat: { turn: 'idle' } },
    newDraft: { ...chat, id: id(27), updatedAt: now, sessionId: null },
    offline: { ...chat, id: id(28), nodeOffline: true, chat: { turn: 'running' } }
  })
  const counts = historyByStatus(rows, { [id(25)]: true, [id(22)]: true }, now)
  expect(LINE_FILTERS.map(filter => counts[filter].length)).toEqual([9, 2, 2, 2])
  expect(counts.review.map(entry => entry.value.id)).toEqual([id(24), id(25)])
  expect(toggleLineFilter('waiting', 'waiting')).toBe('all')
  expect(toggleLineFilter('waiting', 'running')).toBe('running')
})

it('uses node IDs as group identities even when labels are identical', () => {
  const nodes = [node, { ...node, id: 'remote-2' }]
  const entries = conversationHistory({
    first: { ...chat, nodeId: node.id },
    second: { ...chat, id: id(21), nodeId: 'remote-2' },
    local: { ...chat, id: id(22) },
    explicitLocal: { ...chat, id: id(23), nodeId: 'local' },
    pinned: { ...chat, id: id(24), pinnedAt: 2 }
  })
  expect(arrangeHistory(entries, 'node', 'recent', nodes).map(group => [group.key, group.items.length])).toEqual([
    ['pinned', 1], ['node:local', 2], [`node:${node.id}`, 1], ['node:remote-2', 1]
  ])
  expect(arrangeHistory(entries, 'node', 'title', nodes).at(-1)?.label).toBe(node.label)
})
