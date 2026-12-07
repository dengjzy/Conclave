import { CoreDatabase } from './core-database'
import { expect, it } from 'vitest'
import { legacyId, retiredError, retiredWireFixture, scope, scopedRef } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

const revision = { ...scopedRef, idempotencyKey: 'once' }

it('deliveries.targets', async () => {
  expect(await core.call('deliveries.targets', scope, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.list', async () => {
  expect(await core.call('deliveries.list', { ...scope, matterId: legacyId }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.saveTarget', async () => {
  expect(await core.call('deliveries.saveTarget', { ...scopedRef, name: 'Legacy endpoint', kind: 'channel_publish', route: { mode: 'webhook', url: 'https://example.test/delivery' } }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.removeTarget', async () => {
  expect(await core.call('deliveries.removeTarget', scopedRef, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.materials', async () => {
  expect(await core.call('deliveries.materials', { ...scope, matterId: legacyId }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.draft', async () => {
  expect(await core.call('deliveries.draft', { ...scope, matterId: legacyId, targetId: legacyId, body: 'Release notes', materialIds: [] }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.preview', async () => {
  expect(await core.call('deliveries.preview', revision, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.confirm', async () => {
  expect(await core.call('deliveries.confirm', revision, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.backfill', async () => {
  expect(await core.call('deliveries.backfill', { ...revision, url: 'https://example.test/receipt' }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('deliveries.ingest', async () => {
  expect(await core.call('deliveries.ingest', { ...scope, sourceId: 'legacy-source', eventId: 'old-1', title: 'From an old client', correlationId: 'legacy-link' }, 'delivery_targets', 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
})

it('keeps the historical delivery receipt unchanged on confirm or reopen', async () => {
  const receipt = JSON.stringify({ status: 'verified', receipt: { externalId: 'published-42' } })
  core.db.prepare('INSERT INTO delivery_records (id,space_id,matter_id,idempotency_key,correlation_id,updated_at,data_json) VALUES (?,?,?,?,?,?,?)')
    .run(legacyId, scope.spaceId, legacyId, revision.idempotencyKey, 'correlate-42', 20, receipt)
  expect(await core.call('deliveries.confirm', revision, 'delivery_records')).toEqual(retiredError('delivery-ledger-retired'))
  const reopened = new CoreDatabase(core.file)
  try {
    expect(reopened.database().prepare('SELECT data_json, updated_at FROM delivery_records WHERE id=?').get(legacyId))
      .toEqual({ data_json: receipt, updated_at: 20 })
  } finally { reopened.close() }
})
