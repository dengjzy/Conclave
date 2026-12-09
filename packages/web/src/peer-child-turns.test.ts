import { expect, it } from 'vitest'
import { Conversation } from '@conclave/protocol'
import { chat, id } from '../test/workbench-fixture'
import type { ChatBlock } from './chat-state'
import { groupPeerChildrenByBlock, orderPeerChildrenLikeChat } from './peer-child-turns'

function line(n: number, createdAt: number): Conversation {
  return Conversation.parse({ ...chat, id: id(n), title: `Child ${n}`, createdAt, updatedAt: createdAt })
}

function message(key: string, at: number, kind: 'user' | 'assistant'): ChatBlock {
  return {
    kind: 'entry',
    key,
    entry: {
      kind: 'item',
      item: kind === 'user'
        ? { kind: 'user', id: key, stageId: 'stage', revision: 1, at, text: 'go', images: [] }
        : { kind: 'assistant', id: key, stageId: 'stage', revision: 1, at, text: 'done', streaming: false }
    }
  }
}

const user = (key: string, at: number) => message(key, at, 'user')
const reply = (key: string, at: number) => message(key, at, 'assistant')

function keys(turns: ReturnType<typeof groupPeerChildrenByBlock>): Record<string, string[]> {
  return Object.fromEntries([...turns.byBlockKey].map(([key, children]) => [key, children.map(child => child.id)]))
}

it('puts a child under the last block of the turn that spawned it', () => {
  const first = line(21, 15)
  const second = line(22, 35)
  const turns = groupPeerChildrenByBlock(
    [user('u1', 10), reply('a1', 20), user('u2', 30), reply('a2', 40)],
    [second, first]
  )
  expect(keys(turns)).toEqual({ a1: [first.id], a2: [second.id] })
  expect(turns.trailing).toEqual([])
})

it('keeps every child of one turn in the order it was made', () => {
  const made = [line(31, 26), line(32, 14), line(33, 20)]
  const turns = groupPeerChildrenByBlock([user('u1', 10), reply('a1', 30)], made)
  expect(keys(turns).a1).toEqual([id(32), id(33), id(31)])
})

it('orders children made at the same moment by id, so the list does not jump', () => {
  const turns = groupPeerChildrenByBlock([user('u1', 10), reply('a1', 30)], [line(42, 20), line(41, 20)])
  expect(keys(turns).a1).toEqual([id(41), id(42)])
})

it('holds children made before the first message shown at the end of the chat', () => {
  const older = line(51, 1)
  const shown = line(52, 15)
  const turns = groupPeerChildrenByBlock([user('u1', 10), reply('a1', 20)], [shown, older])
  expect(keys(turns)).toEqual({ a1: [shown.id] })
  expect(turns.trailing).toEqual([older])
})

it('keeps every child at the end when no turn is loaded', () => {
  const turns = groupPeerChildrenByBlock([], [line(61, 20), line(62, 10)])
  expect(keys(turns)).toEqual({})
  expect(turns.trailing.map(child => child.id)).toEqual([id(62), id(61)])
  const noMessages = groupPeerChildrenByBlock([reply('a1', 20)], [line(63, 10)])
  expect(keys(noMessages)).toEqual({})
  expect(noMessages.trailing.map(child => child.id)).toEqual([id(63)])
})

it('anchors a child made while the latest turn still runs to that turn', () => {
  const child = line(71, 25)
  const turns = groupPeerChildrenByBlock([user('u1', 10), user('u2', 20), reply('a2', 30)], [child])
  expect(keys(turns)).toEqual({ a2: [child.id] })
})

it('anchors a child to the message itself when its turn has nothing after it', () => {
  const child = line(81, 25)
  const turns = groupPeerChildrenByBlock([user('u1', 10), user('u2', 20)], [child])
  expect(keys(turns)).toEqual({ u2: [child.id] })
  expect(turns.trailing).toEqual([])
})

it('never drops a child, whatever the page holds', () => {
  const children = [line(91, 1), line(92, 10), line(93, 25), line(94, 400)]
  for (const blocks of [[], [user('u1', 10)], [user('u1', 10), reply('a1', 20)], [user('u1', 10), user('u2', 20), reply('a2', 30)]]) {
    const turns = groupPeerChildrenByBlock(blocks, children)
    const placed = [...turns.byBlockKey.values()].flat()
    expect(placed.length + turns.trailing.length).toBe(children.length)
  }
})

it('orders the switcher by rendered turn, with earlier unloaded children last', () => {
  const older = line(101, 5)
  const first = line(102, 15)
  const nextInTurn = line(103, 19)
  const second = line(104, 35)
  const blocks = [user('u1', 10), reply('a1', 20), user('u2', 30), reply('a2', 40)]
  expect(orderPeerChildrenLikeChat(blocks, [second, older, nextInTurn, first])).toEqual([first, nextInTurn, second, older])
})

it('orders by creation time and then id when the chat is empty without mutating the children', () => {
  const later = line(111, 20)
  const first = line(112, 10)
  const next = line(113, 10)
  const children = Object.freeze([later, next, first])
  expect(orderPeerChildrenLikeChat([], children)).toEqual([first, next, later])
})
