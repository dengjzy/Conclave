import { expect, it } from 'vitest'
import { Conversation } from '@conclave/protocol'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, id, render, seedSpace, wire } from '../../test/workbench-fixture'
import { setSelectedChild, useCore } from '../core-store'
import { InlinePeerChildrenCard } from './InlinePeerChildrenCard'

const parent = Conversation.parse({ ...chat, id: id(100), title: 'Parent Line', projectPaths: ['/repo'] })

function child(n: number, patch: Partial<Conversation> = {}): Conversation {
  return Conversation.parse({
    ...chat, id: id(100 + n), title: `Child ${n}`, createdAt: n, updatedAt: n,
    projectPaths: ['/repo'], origin: { source: 'conclave://line', externalId: parent.id }, ...patch
  })
}

// The card reads the store for who is unread and which child the panel shows.
function setup(children: Conversation[], unseen: Record<string, true> = {}) {
  seedSpace()
  useCore.setState({ conversations: { [parent.id]: parent, ...Object.fromEntries(children.map(each => [each.id, each])) }, unseen })
  return () => {
    beginRender()
    return render(InlinePeerChildrenCard, { parent, children })
  }
}

function openers() {
  return controls().filter(({ type, props }) => type === 'button' && props.className === 'chat-peer-child-open')
}

function header() {
  return control('button', 'className', 'chat-peer-children-header')
}

function opener(index: number): Record<string, unknown> {
  const found = openers()[index]
  if (!found) throw new Error('Missing child row ' + index)
  return found.props
}

it('lists every delegated Line with its agent, title and where it stands', () => {
  const first = child(1, { agent: 'codex', projectPaths: ['/other'] })
  const second = child(2, { chat: { turn: 'awaiting' } })
  const html = setup([first, second])()
  expect(html).toContain('Delegated tasks (2)')
  expect(html).toContain('data-testid="inline-peer-children"')
  expect(html).toContain(first.title)
  expect(html).toContain(second.title)
  expect(html).toContain('data-inline-child="' + first.id + '"')
  expect(html).toContain('other')
  expect(html).toContain('Awaiting approval')
  expect(html).toContain('View')
})

it('summarises only the counts that are not zero, in plain words', () => {
  const running = child(1, { chat: { turn: 'running' } })
  const awaiting = child(2, { chat: { turn: 'awaiting' } })
  const idle = child(3, { chat: { turn: 'idle' } })
  expect(setup([running, awaiting, idle])()).toContain('1 running · 1 waiting · 1 done')
  expect(setup([idle])()).toContain('1 done')
  expect(setup([child(4, { chat: { turn: 'idle' } })], { [child(4).id]: true })()).toContain('1 unread')
})

it('opens by itself for a few children', () => {
  const html = setup([child(1), child(2)])()
  expect(html).toContain('Collapse')
  expect(header()['aria-expanded']).toBe(true)
  expect(openers()).toHaveLength(2)
})

it('folds away a long list until asked', () => {
  const rendered = setup(Array.from({ length: 12 }, (_, n) => child(n + 1)))
  const folded = rendered()
  expect(folded).toContain('Delegated tasks (12)')
  expect(folded).toContain('Expand')
  expect(header()['aria-expanded']).toBe(false)
  expect(openers()).toHaveLength(0)
  dispatch(header(), 'onClick')
  expect(rendered()).toContain('Collapse')
  expect(header()['aria-expanded']).toBe(true)
  expect(openers()).toHaveLength(12)
})

it('opens on its own while a child works, however many there are', () => {
  const working = Array.from({ length: 12 }, (_, n) => child(n + 1, n === 5 ? { chat: { turn: 'running' } } : {}))
  expect(setup(working)()).toContain('data-inline-child="' + id(106) + '"')
})

it('opens on its own while a child waits on the user', () => {
  const waiting = Array.from({ length: 12 }, (_, n) => child(n + 1, n === 2 ? { chat: { turn: 'awaiting' } } : {}))
  expect(setup(waiting)()).toContain('data-inline-child="' + id(103) + '"')
})

it('opens the child in the panel beside its parent', () => {
  const second = child(2)
  setup([child(1), second])()
  dispatch(opener(1), 'onClick')
  expect(useCore.getState().selectedChildByParent[parent.id]).toBe(second.id)
})

it('marks the child whose chat the panel shows, and only that one', () => {
  const first = child(1)
  const second = child(2)
  const rendered = setup([first, second])
  setSelectedChild(parent.id, second.id)
  const html = rendered()
  expect(html).toContain('data-active="true"')
  const rows = controls().filter(({ props }) => props['data-inline-child'] !== undefined)
  expect(rows.map(({ props }) => [props['data-inline-child'], props['data-active']])).toEqual([[first.id, undefined], [second.id, true]])
})

it('stops a running child from its row, beside the button that opens it', () => {
  const { sent } = wire()
  const running = child(1, { chat: { turn: 'running' } })
  const rendered = setup([running])
  const html = rendered()
  expect(html).toContain('</button><button type="button" class="button ghost chat-peer-child-stop"')
  dispatch(control('button', 'className', 'button ghost chat-peer-child-stop'), 'onClick')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.stop', params: { id: running.id } })
})
