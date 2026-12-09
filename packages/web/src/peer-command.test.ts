import { createElement } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { beginRender, controls, dispatch } from '../test/workbench-events'
import { chat, id, render, seedSpace, wire } from '../test/workbench-fixture'
import { ChatComposer } from './components/ChatComposer'
import { MentionField } from './components/ChatMentionField'
import { ConversationDraft } from './components/ConversationDraft'
import { ChatSurfaceContext, conversationSurface } from './components/chat-surface'
import { useCore } from './core-store'

const conversation = { ...chat, peerCliEnabled: true, peerCliTargets: [{ nodeId: 'local', agent: chat.agent }] }

function ActiveComposer() {
  return createElement(ChatSurfaceContext.Provider, { value: conversationSurface(conversation) },
    createElement(ChatComposer, { conversation, state: null }))
}

function composerInput() {
  const input = controls().find(({ type }) => type === MentionField)
  if (!input) throw new Error('Missing composer input')
  return input.props
}

function enterText(text: string) {
  dispatch(composerInput(), 'setValue', { text, mentions: [] })
}

function press(key: string) {
  dispatch(composerInput(), 'onKeyDownCapture', { key, nativeEvent: { isComposing: false }, preventDefault() {} })
}

describe.each([
  { name: 'ChatComposer', component: ActiveComposer },
  { name: 'ConversationDraft', component: ConversationDraft }
])('$name slash menu', ({ component }) => {
  beforeEach(() => {
    seedSpace()
    wire(['schedules'])
    useCore.setState({
      conversationDraftTarget: { nodeId: 'local', agent: chat.agent },
      chatCommands: [{ id: id(11), name: 'review', description: 'Review the change', prompt: 'Review $ARGUMENTS', projectPath: null, createdAt: 1 }]
    })
  })

  function view() {
    beginRender()
    return render(component, {})
  }

  it('omits the built-in /peer and keeps /schedule available', () => {
    view()
    enterText('/')
    const menu = view()
    expect(menu).toContain('>/schedule</span>')
    expect(menu).toContain('>/review</span>')
    expect(menu).not.toContain('>/peer</span>')

    enterText('/peer')
    expect(view()).not.toContain('aria-label="Slash commands"')
    expect(composerInput().value).toMatchObject({ text: '/peer' })

    enterText('/sch')
    view()
    press('Tab')
    view()
    expect(composerInput().value).toMatchObject({ text: '/schedule ' })
    press('Enter')
    expect(view()).toContain('role="dialog" aria-label="Schedule message"')
  })

  it('expands a saved command with arguments into editable text', () => {
    view()
    enterText('/rev')
    expect(view()).toContain('>/review</span>')
    press('Enter')
    view()
    expect(composerInput().value).toMatchObject({ text: '/review ' })

    enterText('/review the release')
    view()
    press('Enter')
    expect(view()).not.toContain('aria-label="Slash commands"')
    expect(composerInput().value).toMatchObject({ text: 'Review the release' })
  })
})
