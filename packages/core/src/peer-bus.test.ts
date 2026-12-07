import { expect, it } from 'vitest'
import { binding, legacyId, retiredError, retiredWireFixture } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('peer.messages', async () => {
  expect(await core.call('peer.messages', { runId: legacyId }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('peer.list', async () => {
  expect(await core.call('peer.list', binding, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('peer.send', async () => {
  expect(await core.call('peer.send', { ...binding, toPeer: 'writer', body: 'Review complete', idempotencyKey: 'sent' }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('rejects forwarding an artifact to a peer', async () => {
  expect(await core.call('peer.send', { ...binding, toPeer: 'writer', body: 'Referring to an artifact', artifactIds: [legacyId], idempotencyKey: 'artifact' }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('rejects peer output publication', async () => {
  expect(await core.call('peer.send', { ...binding, toPeer: 'writer', body: 'Publishing an output', outputs: [{ outputName: 'report', path: '/workspace/report.md', kind: 'report', title: 'Report' }], idempotencyKey: 'publish' }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('rejects legacy message replays', async () => {
  expect(await core.call('peer.send', { ...binding, toPeer: 'writer', body: 'Replay', idempotencyKey: 'sent' }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('peer.done', async () => {
  expect(await core.call('peer.done', { ...binding, summary: 'Summary' }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('rejects peer completion with outbox discard', async () => {
  expect(await core.call('peer.done', { ...binding, summary: '', discardPending: true }, 'peer_messages')).toEqual(retiredError('peer-bus-retired'))
})

it('still validates the v19 peer envelope before rejecting it', async () => {
  expect(await core.raw('peer.send', { ...binding, toPeer: 'writer' })).toMatchObject({ error: { data: { reason: 'invalid-params' } } })
})

it('does not advertise the legacy run scheduler', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features).not.toContain('workflow-runs-v2')
})

it('retains real v19 method-not-found semantics for an unknown peer method', async () => {
  expect(await core.raw('peer.unknown', binding)).toMatchObject({ error: { code: -32601 } })
})

it('keeps the protocol version when removing peer orchestration', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).protocolVersion).toBe(19)
})
