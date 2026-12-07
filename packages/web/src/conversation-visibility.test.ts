import { id, chat, render, seedSpace, space } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { activeSpaceSnapshot, selectConversation, switchSpace, useCore } from './core-store'
import { filterConversationsForSpace } from './workbench-filter'
import { usePreferences } from './preferences'
import { ConversationList } from './components/ConversationList'

const legacy = { ...chat, id: id(20), spaceId: undefined, title: 'Legacy chat' }
const side = { ...chat, id: id(21), spaceId: 'other', title: 'Secret plans' }
const rows = { [chat.id]: chat, [side.id]: side, [legacy.id]: legacy }
const list = (spaceId: string) => filterConversationsForSpace(rows, spaceId)

it("places unscoped historical conversations only in the default space", () => {
  expect(list('default')).toEqual({ [legacy.id]: legacy })
  expect(list(space.id)[legacy.id]).toBeUndefined()
  expect(list('other')[legacy.id]).toBeUndefined()
  expect(legacy.spaceId).toBeUndefined()
})

it("separates visible conversation maps for each space", () => {
  expect(Object.keys(list(space.id))).toEqual([chat.id])
  expect(Object.keys(list('other'))).toEqual([side.id])
  expect(Object.keys(list('missing'))).toEqual([])
  expect(list('other')[side.id]?.title).toBe('Secret plans')
})

it("does not relabel records when a workbench selection changes", () => {
  seedSpace()
  useCore.setState({ conversations: rows })
  switchSpace('other')
  expect(useCore.getState().conversations[chat.id]?.spaceId).toBe(space.id)
  expect(useCore.getState().conversations[side.id]?.spaceId).toBe('other')
  expect(useCore.getState().conversations[legacy.id]?.spaceId).toBeUndefined()
  expect(useCore.getState().selectedConversationId).toBeNull()
})

it("scopes conversation titles and row counts in the live sidebar", () => {
  seedSpace()
  useCore.setState({ conversations: rows })
  const html = render(ConversationList, {})
  expect(html).toContain('Side chat')
  expect(html).not.toContain('Secret plans')
  expect(html).not.toContain('Legacy chat')
  expect(html).toContain('Conversations')
})

it("keeps pinned conversations hidden across spaces", () => {
  seedSpace()
  useCore.setState({ conversations: { ...rows, [side.id]: { ...side, pinnedAt: 9 } } })
  const html = render(ConversationList, {})
  expect(html).not.toContain('Secret plans')
  expect(html).toContain('Side chat')
  expect(html).not.toContain('Legacy chat')
  expect(list(space.id)[chat.id]).toBe(chat)
})

it("returns only archived conversations from the selected space", () => {
  seedSpace()
  usePreferences.setState({ showArchivedConversations: true })
  useCore.setState({ conversations: { [chat.id]: { ...chat, archivedAt: 3 }, [side.id]: { ...side, archivedAt: 3 } } })
  const html = render(ConversationList, {})
  expect(html).toContain('Side chat')
  expect(html).not.toContain('Secret plans')
  expect(html).toContain('Archived')
  expect(useCore.getState().conversations[side.id]?.archivedAt).toBe(3)
})

it("keeps an empty space isolated even when others contain recent conversations", () => {
  seedSpace()
  useCore.setState({ spaces: [space, { ...space, id: 'empty' }], conversations: rows })
  switchSpace('empty')
  const html = render(ConversationList, {})
  expect(html).not.toContain('Side chat')
  expect(html).not.toContain('Secret plans')
  expect(html).not.toContain('Legacy chat')
  expect(activeSpaceSnapshot().space.id).toBe('empty')
})

it("prevents programmatic selection of a different space conversation", () => {
  seedSpace()
  useCore.setState({ conversations: rows })
  selectConversation(chat.id)
  selectConversation(side.id)
  expect(useCore.getState().selectedConversationId).toBe(chat.id)
  expect(activeSpaceSnapshot().space.id).toBe(space.id)
  expect(useCore.getState().section).toBe('conversations')
  expect(list(space.id)[side.id]).toBeUndefined()
})

it("drops the foreground conversation while switching", () => {
  seedSpace()
  useCore.setState({ conversations: rows, spaces: [space, { ...space, id: 'other' }] })
  selectConversation(chat.id)
  switchSpace('other')
  const html = render(ConversationList, {})
  expect(useCore.getState().selectedConversationId).toBeNull()
  expect(html).not.toContain('Side chat')
  expect(html).toContain('Secret plans')
  expect(useCore.getState().section).toBe('conversations')
})

it("recovers an unknown saved space with a valid fallback", () => {
  seedSpace()
  usePreferences.setState({ activeSpaceId: 'removed' })
  const html = render(ConversationList, {})
  expect(activeSpaceSnapshot().space.id).toBe(space.id)
  expect(html).toContain('Side chat')
  expect(html).not.toContain('Secret plans')
  expect(Object.keys(list(space.id))).toEqual([chat.id])
})

it("keeps the default space accessible before the first connection", () => {
  useCore.setState({ spaces: [], conversations: rows })
  const html = render(ConversationList, {})
  expect(activeSpaceSnapshot().space.id).toBe('default')
  expect(html).toContain('Legacy chat')
  expect(html).not.toContain('Side chat')
  expect(html).not.toContain('Secret plans')
})

it('keeps workflow-owned sessions in their matter timeline', () => {
  seedSpace()
  const worker = { ...chat, id: id(40), title: 'Release worker', workflowManaged: true }
  useCore.setState({ conversations: { [chat.id]: chat, [worker.id]: worker } })
  const html = render(ConversationList, {})
  expect(html).toContain('Side chat')
  expect(html).not.toContain('Release worker')
  expect(useCore.getState().conversations[worker.id]?.id).toBe(worker.id)
})

it('rejects selecting the workflow conversation directly outside its matter', () => {
  seedSpace()
  const worker = { ...chat, id: id(41), workflowManaged: true }
  useCore.setState({ conversations: { [chat.id]: chat, [worker.id]: worker } })
  selectConversation(chat.id)
  selectConversation(worker.id)
  expect(useCore.getState().selectedConversationId).toBe(chat.id)
  expect(useCore.getState().section).toBe('conversations')
  expect(useCore.getState().conversationDraft).toBe(false)
  expect(activeSpaceSnapshot().space.id).toBe(space.id)
})
