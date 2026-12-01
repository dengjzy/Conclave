import { chat, id } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { replaySummaryChanges } from './attention-summaries'

it("indexes the original snapshots by ID", () => {
  const two = { ...chat, id: id(2) }
  const rows = replaySummaryChanges([chat, two], new Map())
  expect(rows[chat.id]).toBe(chat)
  expect(rows[two.id]).toBe(two)
})

it("updates newer rows ahead of a list response", () => {
  const next = { ...chat, title: 'Newer' }
  const rows = replaySummaryChanges([chat], new Map([[chat.id, next]]))
  expect(rows[chat.id]).toBe(next)
  expect(chat.title).toBe('Side chat')
})

it("keeps an insertion that arrives before the list is ready", () => {
  const found = replaySummaryChanges([], new Map([[chat.id, chat]]))
  expect(found[chat.id]).toEqual(chat)
  expect(Object.keys(found)).toHaveLength(1)
})

it("drops a stale list member deleted during the read", () => {
  const stale = { ...chat, id: id(2) }
  const rows = replaySummaryChanges([chat, stale], new Map([[stale.id, null]]))
  expect(rows[stale.id]).toBeUndefined()
  expect(rows[chat.id]).toEqual(chat)
})

it("handles irrelevant deletions without clearing the rest of the catalog", () => {
  const gone = id(23)
  const rows = replaySummaryChanges([chat], new Map([[gone, null]]))
  expect(rows[chat.id]).toBe(chat)
  expect(rows[gone]).toBeUndefined()
})

it("replays the final state for an ID created and then deleted during bootstrap", () => {
  const pending = new Map<string, typeof chat | null>([[chat.id, chat]])
  pending.set(chat.id, null)
  const rows = replaySummaryChanges([chat], pending)
  expect(Object.keys(rows)).toEqual([])
  expect(rows[chat.id]).toBeUndefined()
})

it('preserves the private workflow marker in a newer snapshot', () => {
  const owned = { ...chat, workflowManaged: true }
  const rows = replaySummaryChanges([chat], new Map([[chat.id, owned]]))
  expect(rows[chat.id]?.workflowManaged).toBe(true)
  expect(rows[chat.id]?.spaceId).toBe(chat.spaceId)
  expect(chat.workflowManaged).toBeUndefined()
})
