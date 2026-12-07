import { expect, it } from 'vitest'
import { binding, retiredError, retiredWireFixture } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('does not enqueue a peer message into the outbox', async () => {
  expect(await core.call('peer.send', { ...binding, toPeer: 'worker', body: 'A queued note', idempotencyKey: 'once' }, 'peer_messages', 'outbox_effects')).toEqual(retiredError('peer-bus-retired'))
})

it('does not discard pending outbox effects', async () => {
  expect(await core.call('peer.done', { ...binding, summary: 'Complete', discardPending: true }, 'peer_messages', 'outbox_effects')).toEqual(retiredError('peer-bus-retired'))
})
