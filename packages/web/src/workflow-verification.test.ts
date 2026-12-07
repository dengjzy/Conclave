import { expect, it } from 'vitest'
import { chat, seedSpace, wire } from '../test/workbench-fixture'
import { openMergeDraft } from './line-branch-map'
import { composerDraft, saveComposerDraft, EMPTY_DRAFT } from './composer-drafts'
import { useCore } from './core-store'

it('keeps map merge prompts editable and never sends them', () => {
  seedSpace()
  const { sent } = wire()
  openMergeDraft(chat, 'review/one', '/repo')
  expect(sent).toEqual([])
  expect(composerDraft(chat.id).text).toContain('review/one')
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})

it('opens the selected Line rather than a run verification panel', () => {
  seedSpace()
  openMergeDraft(chat, 'review/two', '/repo')
  expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: chat.id })
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})

it('preserves the local working directory in a merge draft', () => {
  seedSpace()
  openMergeDraft(chat, 'review/three', '/different-checkout')
  expect(composerDraft(chat.id).text).toContain('/different-checkout')
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})

it('instructs the agent not to merge automatically', () => {
  seedSpace()
  openMergeDraft(chat, 'review/four', '/repo')
  expect(composerDraft(chat.id).text).toContain('do not edit files, merge, or push')
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})
