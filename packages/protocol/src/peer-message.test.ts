import { expect, it } from 'vitest'
import { PeerBinding, PeerDone, PeerReceipt, PeerSend } from './peer-rpc'
import { PeerMessage } from './work-run'
import { rpcSchemas } from './rpc'

const id = '85bc897a-2f2e-49af-b29d-0bb81b0ea131'
const binding = { runId: id, stepRunId: id, conversationId: id, peerId: 'qa' }
const send = { toPeer: 'dev', body: 'Please verify.', idempotencyKey: 'attempt1/check' }
const output = { outputName: 'report', path: 'result.txt', kind: 'report', title: 'Result' }
const message = { id, runId: id, spaceId: 'lab', fromStepRunId: id, toStepRunId: id,
  fromPeer: 'qa', toPeer: 'dev', hopNumber: 1, idempotencyKey: 'ref', requestFingerprint: 'hash', body: ' review ', createdAt: 5, status: 'delivered' }

it('requires the complete run/step/conversation binding on a sending peer', () => {
  expect(PeerBinding.parse(binding)).toEqual(binding)
  expect(PeerBinding.safeParse({ ...binding, runId: 'other' }).success).toBe(false)
  expect(PeerBinding.safeParse({ ...binding, stepRunId: '' }).success).toBe(false)
  expect(PeerBinding.safeParse({ ...binding, conversationId: null }).success).toBe(false)
  expect(PeerBinding.safeParse({ ...binding, peerId: '' }).success).toBe(false)
})

it('limits delivery requests to a peer address, message and idempotency key', () => {
  expect(PeerSend.parse(send)).toMatchObject({ artifactIds: [], outputs: [] })
  expect(PeerSend.safeParse({ ...send, body: ' ' }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, body: 'x'.repeat(20001) }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, idempotencyKey: '' }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, toPeer: 'x'.repeat(65) }).success).toBe(false)
})

it('validates published output names, paths and artifact IDs before delivery', () => {
  expect(PeerSend.parse({ ...send, outputs: [output], artifactIds: [id] }).outputs).toEqual([output])
  expect(PeerSend.safeParse({ ...send, outputs: [{ ...output, outputName: 'bad/path' }] }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, outputs: [{ ...output, path: '' }] }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, artifactIds: ['invalid'] }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, outputs: Array(17).fill(output) }).success).toBe(false)
})

it('keeps worker supplied data out of server-assigned receipt fields', () => {
  expect(PeerSend.safeParse({ ...send, hopNumber: 3 }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, status: 'delivered' }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, outputs: [{ ...output, digest: 'unverified' }] }).success).toBe(false)
  expect(PeerSend.safeParse({ ...send, artifactIds: Array(17).fill(id) }).success).toBe(false)
  expect(PeerSend.parse({ ...send, toPeer: 'documentation' }).toPeer).toBe('documentation')
})

it('requires explicit opt-in to discard outstanding messages when finishing', () => {
  expect(PeerDone.parse({ summary: 'Verified' }).discardPending).toBe(false)
  expect(PeerDone.parse({ summary: '', discardPending: true }).discardPending).toBe(true)
  expect(PeerDone.safeParse({ summary: 'x'.repeat(16001) }).success).toBe(false)
  expect(PeerDone.safeParse({}).success).toBe(false)
  expect(PeerDone.safeParse({ summary: '', forceRelease: true }).success).toBe(false)
})

it('reads peer traffic for one run from the user-facing wire', () => {
  expect(rpcSchemas['peer.messages'].params.parse({ runId: id })).toEqual({ runId: id })
  expect(rpcSchemas['peer.messages'].params.safeParse({ conversationId: id }).success).toBe(false)
  expect(rpcSchemas['peer.messages'].result.parse([message])[0]?.body).toBe('review')
  expect(rpcSchemas['peer.messages'].result.parse([])).toEqual([])
  expect(rpcSchemas['peer.messages'].result.safeParse({ messages: [message] }).success).toBe(false)
})

it('retains recoverable and terminal delivery states on readback', () => {
  expect(PeerMessage.parse({ ...message, status: 'queued' }).status).toBe('queued')
  expect(PeerMessage.parse({ ...message, status: 'delivering' }).status).toBe('delivering')
  expect(PeerMessage.parse({ ...message, status: 'uncertain' }).status).toBe('uncertain')
  expect(PeerMessage.parse({ ...message, status: 'rejected' }).status).toBe('rejected')
  expect(PeerMessage.parse({ ...message, status: 'dropped' }).status).toBe('dropped')
})

it('recovers routing and publication metadata in a persisted delivery receipt', () => {
  const row = PeerMessage.parse({ ...message, deliveredAt: 9, deliveredStageId: id, artifactIds: [id], publishedArtifactIds: [id] })
  expect(row.deliveredAt).toBe(9)
  expect(row.deliveredStageId).toBe(id)
  expect(row.artifactIds).toEqual([id])
  expect(row.publishedArtifactIds).toEqual([id])
  expect([row.fromPeer,row.toPeer]).toEqual(['qa','dev'])
})

it('rejects malformed receipts at the RPC result boundary', () => {
  const receipt = { messageId: id, hopNumber: 1, artifactIds: [], publishedArtifactIds: [], status: 'queued' }
  expect(PeerReceipt.parse(receipt)).toEqual(receipt)
  expect(PeerReceipt.safeParse({ ...receipt, hopNumber: 0 }).success).toBe(false)
  expect(PeerReceipt.safeParse({ ...receipt, status: 'lost' }).success).toBe(false)
  expect(PeerReceipt.safeParse({ ...receipt, messageId: 'bad' }).success).toBe(false)
  expect(PeerReceipt.safeParse({ ...receipt, artifactIds: ['foreign'] }).success).toBe(false)
})
