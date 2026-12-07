import { CoreDatabase } from './core-database'
import { expect, it } from 'vitest'
import { retiredError, retiredWireFixture, scope, scopedRef } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('intake.list', async () => {
  expect(await core.call('intake.list', scope, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
})

it('does not enroll a new poller', async () => {
  expect(await core.call('intake.save', { ...scope, name: 'Legacy feed', kind: 'rss', url: 'https://example.test/feed', intervalMinutes: 30, enabled: true }, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
})

it('does not check a legacy source', async () => {
  expect(await core.call('intake.check', scopedRef, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
})

it('does not erase legacy configuration', async () => {
  expect(await core.call('intake.remove', scopedRef, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
})

it('does not issue a legacy credential', async () => {
  expect(await core.call('intake.webhookKey', scopedRef, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
})

it('reopens an old polling source with its revision and cursor unchanged', async () => {
  const config = JSON.stringify({ name: 'Incoming feed', enabled: true, kind: 'rss', url: 'https://example.test/feed', intervalMinutes: 30 })
  core.db.prepare('INSERT INTO intake_sources (id,space_id,config,revision,cursor,checked_at) VALUES (?,?,?,?,?,?)')
    .run(scopedRef.id, scope.spaceId, config, 2, 'cursor-before-upgrade', 10)
  expect(await core.call('intake.check', scopedRef, 'intake_sources')).toEqual(retiredError('assembly-hub-retired'))
  const reopened = new CoreDatabase(core.file)
  try {
    expect(reopened.database().prepare('SELECT config, revision, cursor, checked_at FROM intake_sources WHERE id=?').get(scopedRef.id))
      .toEqual({ config, revision: 2, cursor: 'cursor-before-upgrade', checked_at: 10 })
  } finally { reopened.close() }
})
