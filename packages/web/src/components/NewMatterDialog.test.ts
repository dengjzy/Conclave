import { expect, it } from 'vitest'
import { chat, node, seedSpace, space, wire } from '../../test/workbench-fixture'
import { openConversationDraft, useCore } from '../core-store'
import { usePreferences } from '../preferences'

it('creates a local draft without creating any conversation row', () => {
  seedSpace()
  const { sent } = wire()
  openConversationDraft()
  expect(sent).toEqual([])
  expect(Object.keys(useCore.getState().conversations)).toEqual([chat.id])
})

it('leaves the draft target unset so the composer can use the saved default node', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, defaultNodeId: node.id }] })
  openConversationDraft()
  expect(useCore.getState().conversationDraftTarget).toBeNull()
})

it('uses an explicit node and agent for a draft from the Nodes page', () => {
  seedSpace()
  openConversationDraft([], null, node.id, 'pi', 'provider')
  expect(useCore.getState().conversationDraftTarget).toEqual({ nodeId: node.id, agent: 'pi', provider: 'provider' })
})

it('serializes only Line metadata in the draft tab', () => {
  seedSpace()
  openConversationDraft(['/tmp/project'])
  expect(usePreferences.getState().workspaceTabs[space.id]?.tabs).toEqual([{ kind: 'draft', id: expect.any(String), paths: ['/tmp/project'], from: null, target: null }])
})
