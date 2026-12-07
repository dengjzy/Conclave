import { expect, it } from 'vitest'
import { chat, id } from '../../test/workbench-fixture'
import { conversationHistory, shownHistoryRows, sortHistory } from '../conversation-history'

const entries = conversationHistory({
  a: { ...chat, id: id(21), title: 'Alpha', createdAt: 2, updatedAt: 2 },
  b: { ...chat, id: id(22), title: 'Beta', createdAt: 1, updatedAt: 3 },
  c: { ...chat, id: id(23), title: 'Gamma', createdAt: 3, updatedAt: 1 }
})

it('gives recent sorting precedence to updates', () => {
  expect(sortHistory(entries, 'recent').map(row => row.value.id)).toEqual([22, 21, 23].map(id))
})

it('sorts by creation time when requested', () => {
  expect(sortHistory(entries, 'created').map(row => row.value.id)).toEqual([23, 21, 22].map(id))
})

it('sorts by localized title when requested', () => {
  expect(sortHistory(entries, 'title').map(row => row.value.id)).toEqual([21, 22, 23].map(id))
})

it('retains a selected row beyond the collapse limit', () => {
  expect(shownHistoryRows(entries, `single:${id(23)}`, 1).map(row => row.value.id)).toEqual([id(21), id(23)])
})
