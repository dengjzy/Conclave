import { expect, it } from 'vitest'
import { chat, id, node } from '../test/workbench-fixture'
import { arrangeHistory, conversationHistory, toggleLineFilter } from './conversation-history'

it('clears a repeated activity filter', () => {
  expect(toggleLineFilter('running', 'running')).toBe('all')
})

it('switches from waiting to review', () => {
  expect(toggleLineFilter('waiting', 'review')).toBe('review')
})

it('groups unpinned Lines together by default', () => {
  expect(arrangeHistory(conversationHistory({ line: chat }), 'none', 'recent')).toMatchObject([{ key: 'all', items: [{ value: { id: chat.id } }] }])
})

it('keeps pinned Lines at the top independently of node scope', () => {
  const rows = conversationHistory({ a: chat, b: { ...chat, id: id(63), nodeId: node.id, pinnedAt: 1 } })
  expect(arrangeHistory(rows, 'node', 'recent', [node]).map(group => group.key)).toEqual(['pinned', 'node:local'])
})
