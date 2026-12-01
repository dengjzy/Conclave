import { z } from 'zod'
import { Artifact, StepOutputName } from './artifact'
import { PeerMessage, PeerMessageStatus, PeerState, RunStatus } from './work-run'

export const PeerBinding = z.object({
  runId: z.string().uuid(),
  stepRunId: z.string().uuid(),
  conversationId: z.string().uuid(),
  peerId: z.string().min(1).max(64)
})
export type PeerBinding = z.infer<typeof PeerBinding>

export const PeerSend = z
  .object({
    toPeer: PeerBinding.shape.peerId,
    body: PeerMessage.shape.body,
    artifactIds: z.array(z.string().uuid()).max(16).default([]),
    outputs: z
      .array(
        z
          .object({
            outputName: StepOutputName,
            path: z.string().min(1).max(4096),
            kind: Artifact.shape.kind,
            title: Artifact.shape.title
          })
          .strict()
      )
      .max(16)
      .default([]),
    idempotencyKey: PeerMessage.shape.idempotencyKey
  })
  .strict()
export const PeerDone = z
  .object({ summary: z.string().max(16000), discardPending: z.boolean().default(false) })
  .strict()
export const PeerMember = z.object({
  peerId: PeerBinding.shape.peerId,
  stepKey: z.string(),
  laneKey: z.string().nullable(),
  hostNodeId: z.string(),
  status: RunStatus,
  peerState: PeerState.nullable()
})
export const PeerReceipt = z.object({
  messageId: z.string().uuid(),
  hopNumber: z.number().int().positive(),
  artifactIds: z.array(z.string().uuid()),
  publishedArtifactIds: z.array(z.string().uuid()),
  status: PeerMessageStatus
})
export const peerRpcMethods = {
  'peer.messages': { params: z.object({ runId: PeerBinding.shape.runId }), result: z.array(PeerMessage) },
  'peer.list': { params: PeerBinding, result: z.array(PeerMember) },
  'peer.send': { params: PeerBinding.extend(PeerSend.shape), result: PeerReceipt },
  'peer.done': { params: PeerBinding.extend(PeerDone.shape), result: z.object({ ok: z.literal(true) }) }
}
