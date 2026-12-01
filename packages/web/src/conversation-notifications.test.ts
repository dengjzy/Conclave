import type { Conversation } from '@conclave/protocol'
import { id, chat } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { attentionCount, noticesBetween, type Snapshot } from './attention'

const idle: Conversation = { ...chat, chat: { turn: 'idle' } }
const running: Conversation = { ...chat, chat: { turn: 'running' } }
const awaiting: Conversation = { ...chat, chat: { turn: 'awaiting' } }
const failed: Conversation = { ...chat, sessionId: null, lastExit: { at: 3, code: 1 } }
const group = (c: Conversation) => ({ ...c, discussionId: id(77) })
const helper = (c: Conversation) => ({ ...c, helperOf: id(88) })
const archived = (c: Conversation) => ({ ...c, archivedAt: 3 })
const snapshot = (c?: Conversation, unseen = false): Snapshot => ({
  conversations: c ? { [c.id]: c } : {}, unseen: c && unseen ? { [c.id]: true } : {}
})

it("keeps initial discovery quiet", () => {
  const before = snapshot(undefined)
  const after = snapshot(running)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("displays existing approvals without generating a fresh notice", () => {
  const before = snapshot(undefined)
  const after = snapshot(awaiting)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(1)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("keeps an empty catalog quiet", () => {
  const before = snapshot(running)
  const after = snapshot(undefined)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("does not reannounce a previously visible running turn", () => {
  const before = snapshot(running)
  const after = snapshot(running)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("does not reannounce a waiting turn", () => {
  const before = snapshot(awaiting)
  const after = snapshot(awaiting)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(1)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("notifies on a new request during execution", () => {
  const before = snapshot(running)
  const after = snapshot(awaiting)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(1)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("notifies on a request before the first turn begins", () => {
  const before = snapshot(idle)
  const after = snapshot(awaiting)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(1)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("does not interrupt when the user has answered", () => {
  const before = snapshot(awaiting)
  const after = snapshot(running)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("announces the end of an active turn", () => {
  const before = snapshot(running)
  const after = snapshot(idle)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("announces a completed turn after approval", () => {
  const before = snapshot(awaiting)
  const after = snapshot(idle)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("reports a crash during a turn", () => {
  const before = snapshot(running)
  const after = snapshot(failed)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("does not repeat a previously reported crash", () => {
  const before = snapshot(failed)
  const after = snapshot(failed)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("does not announce a recovered agent until there is work", () => {
  const before = snapshot(failed)
  const after = snapshot(idle)
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("ignores delegated helper requests", () => {
  const before = snapshot(helper(running))
  const after = snapshot(helper(awaiting))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("ignores completed helper turns", () => {
  const before = snapshot(helper(running))
  const after = snapshot(helper(idle))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("ignores helper crash reports", () => {
  const before = snapshot(helper(running))
  const after = snapshot(helper(failed))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("allows a historical member to request a decision", () => {
  const before = snapshot(group(running))
  const after = snapshot(group(awaiting))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(1)
  expect(notices).toHaveLength(1)
  expect(notices[0]?.target).toEqual({ kind: 'conversation', id: chat.id })
})

it("does not disrupt the user for completed member turns", () => {
  const before = snapshot(group(running))
  const after = snapshot(group(idle))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("hides an archived approval", () => {
  const before = snapshot(awaiting)
  const after = snapshot(archived(awaiting))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it("hides new notifications from an archived chat", () => {
  const before = snapshot(running)
  const after = snapshot(archived(failed))
  const notices = noticesBetween(before, after)
  expect(attentionCount(after)).toBe(0)
  expect(notices).toHaveLength(0)
  expect(notices[0]?.target).toBeUndefined()
})

it('keeps workflow-owned waits and completions inside their matter', () => {
  const before = snapshot({ ...running, workflowManaged: true })
  const wait = snapshot({ ...awaiting, workflowManaged: true }, true)
  const finished = snapshot({ ...idle, workflowManaged: true }, true)
  expect(attentionCount(wait)).toBe(0)
  expect(noticesBetween(before, wait)).toEqual([])
  expect(noticesBetween(before, finished)).toEqual([])
})
