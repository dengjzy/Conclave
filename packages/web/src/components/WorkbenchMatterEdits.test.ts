import { expect, it } from 'vitest'
import { chat, seedSpace, space } from '../../test/workbench-fixture'
import { completeConversationDraft, openConversationDraft, setSection, useCore } from '../core-store'
import { usePreferences } from '../preferences'

it('replaces a sent draft tab without retaining workflow metadata', () => {
  seedSpace()
  openConversationDraft()
  completeConversationDraft(useCore.getState().conversationDraftKey, chat)
  expect(usePreferences.getState().workspaceTabs[space.id]?.tabs).toEqual([{ kind: 'conversation', id: chat.id }])
})

it('does not steal focus when an inactive draft completes', () => {
  seedSpace()
  openConversationDraft()
  const draft = useCore.getState().conversationDraftKey
  setSection('conversations')
  openConversationDraft(['/next'])
  completeConversationDraft(draft, chat)
  expect(useCore.getState().conversationDraftProjects).toEqual({ paths: ['/next'] })
})

it('ignores a completion for a missing draft', () => {
  seedSpace()
  completeConversationDraft('missing', chat)
  expect(usePreferences.getState().workspaceTabs[space.id]).toBeUndefined()
})
