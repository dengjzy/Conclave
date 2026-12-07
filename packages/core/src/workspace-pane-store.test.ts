import { CoreDatabase } from './core-database'
import { expect, it } from 'vitest'
import { legacyId, retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

const tab = { ...scope, tabId: 'legacy-pane' }
const state = { mode: 'room', focused: null, tree: { type: 'pane', kind: 'room', id: 'room' } } as const

it('workspace.paneState', async () => {
  expect(await core.call('workspace.paneState', { ...tab, initial: state }, 'workspace_panes', 'workspace_room_messages')).toEqual(retiredError('workspace-panes-retired'))
})

it('workspace.savePanes', async () => {
  expect(await core.call('workspace.savePanes', { ...tab, state, revision: 3 }, 'workspace_panes', 'workspace_room_messages')).toEqual(retiredError('workspace-panes-retired'))
})

it('workspace.roomMessages', async () => {
  expect(await core.call('workspace.roomMessages', tab, 'workspace_panes', 'workspace_room_messages')).toEqual(retiredError('workspace-panes-retired'))
})

it('workspace.summon', async () => {
  expect(await core.call('workspace.summon', { ...tab, id: legacyId, conversationId: legacyId, text: 'Please join' }, 'workspace_panes', 'workspace_room_messages')).toEqual(retiredError('workspace-panes-retired'))
})

it('rejects the room stream and member summon aliases', async () => {
  expect(await core.call('workspace.roomStream', tab)).toEqual(retiredError('workspace-panes-retired'))
  expect(await core.call('workspace.summonMember', { ...tab, id: legacyId, conversationId: legacyId, text: 'Join' })).toEqual(retiredError('workspace-panes-retired'))
})

it('does not overwrite an existing pane layout or room message', async () => {
  const saved = JSON.stringify({ ...state, focused: 'room' })
  const message = JSON.stringify({ id: legacyId, conversationId: legacyId, text: 'Historical reply', status: 'sent' })
  core.db.prepare('INSERT INTO workspace_panes (space_id,tab_id,revision,state_json) VALUES (?,?,?,?)').run(scope.spaceId, tab.tabId, 3, saved)
  core.db.prepare('INSERT INTO workspace_room_messages (space_id,tab_id,id,data_json) VALUES (?,?,?,?)').run(scope.spaceId, tab.tabId, legacyId, message)
  expect(await core.call('workspace.savePanes', { ...tab, state, revision: 3 }, 'workspace_panes')).toEqual(retiredError('workspace-panes-retired'))
  const reopened = new CoreDatabase(core.file)
  try {
    expect(reopened.database().prepare('SELECT revision,state_json FROM workspace_panes WHERE tab_id=?').get(tab.tabId))
      .toEqual({ revision: 3, state_json: saved })
    expect(reopened.database().prepare('SELECT data_json FROM workspace_room_messages WHERE id=?').get(legacyId))
      .toEqual({ data_json: message })
  } finally { reopened.close() }
})
