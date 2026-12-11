import { ChatItem, type Conversation } from '@conclave/protocol'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, render, wire } from '../../test/workbench-fixture'
import { cancelHandoff, proposeHandoff } from '../chat-handoff'
import { ChatComposer } from './ChatComposer'
import { ChatPicker } from './ChatPicker'
import { ChatSurfaceContext, conversationSurface } from './chat-surface'

const stage = ChatItem.parse({
  id: 'state', stageId: 'stage', revision: 0, at: 1, kind: 'state', permissionMode: 'bypass', permissionModes: ['ask', 'bypass'],
  model: null, models: [], effort: null, context: null, todos: [], activity: null, queued: null
})
const original: Conversation = { ...chat, agent: 'antigravity', chatOptions: { permissionMode: 'bypass', model: null, effort: null } }

function toolbar(conversation: Conversation, running = false) {
  beginRender({ fresh: true })
  return render(() => createElement(ChatSurfaceContext.Provider, { value: conversationSurface(conversation) },
    createElement(ChatComposer, { conversation, state: running && stage.kind === 'state' ? stage : null })), {})
}

function permissionPicker() {
  const picker = controls().find(node => node.type === ChatPicker && node.props.label === 'Permission mode')
  if (!picker) throw new Error('Missing permission picker')
  return picker.props
}

afterEach(() => cancelHandoff(chat.id))

it.each([false, true])('offers native Auto on legacy idle and live Lines (running=%s)', running => {
  const { sent } = wire(['chat-options'])
  const html = toolbar({ ...original, sessionId: running ? 'session' : null }, running)
  expect(html).toContain('Permission mode：Auto')
  expect(permissionPicker().options).toContainEqual(expect.objectContaining({ value: 'auto', label: 'Auto' }))
  expect(permissionPicker().options).not.toContainEqual(expect.objectContaining({ value: 'bypass' }))
  dispatch(permissionPicker(), 'onChange', 'auto')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.setOption', params: { option: 'permissionMode', value: 'bypass', clientBypass: false } })
})

it('preserves explicit Allow everything on a current running Line', () => {
  const { sent } = wire(['chat-options', 'antigravity-client-bypass'])
  expect(toolbar(original, true)).toContain('Permission mode：Allow everything')
  dispatch(permissionPicker(), 'onChange', 'bypass')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.setOption', params: { value: 'bypass', clientBypass: true } })
})

it('hands off legacy Auto without carrying unrestricted permission to the next Agent', () => {
  const { sent } = wire(['chat-options', 'handoff-mode'])
  proposeHandoff(chat.id, 'codex')
  toolbar({ ...original, sessionId: null })
  expect(permissionPicker().value).toBe('acceptEdits')
  dispatch(control('button', 'className', 'button primary chat-handoff-send'), 'onClick')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.handoff', params: { agent: 'codex', permissionMode: 'acceptEdits' } })
})

it('sends the legacy wire value when handing off to an Agent in native Auto', () => {
  const { sent } = wire(['chat-options', 'handoff-mode'])
  proposeHandoff(chat.id, 'antigravity')
  toolbar({ ...chat, sessionId: null, chatOptions: { permissionMode: 'auto', model: null, effort: null } })
  expect(permissionPicker().value).toBe('auto')
  dispatch(control('button', 'className', 'button primary chat-handoff-send'), 'onClick')
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.handoff', params: { agent: 'antigravity', permissionMode: 'bypass', clientBypass: false } })
})
