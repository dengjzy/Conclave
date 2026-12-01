import { z } from 'zod'
import { Artifact, StepOutputName } from './artifact'

export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)
export const WorkerOutput = z.object({
  outputName: StepOutputName,
  kind: Artifact.shape.kind,
  title: z.string().max(200),
  uriOrPath: z.string().min(1).max(4096),
  digest: Sha256
})
export const WorkerReceipt = z.object({
  status: z.enum(['running', 'succeeded', 'failed']),
  outputs: z.array(WorkerOutput).default([]),
  error: z.string().optional()
})
export const WorkerInputFile = z.object({ path: z.string().min(1), digest: Sha256 })
export const WorkerRequest = z.object({
  capabilityId: z.string().min(1),
  params: z.record(z.string(), z.unknown()),
  digest: z.record(z.string(), Sha256),
  verifiedInputs: z.array(WorkerInputFile).default([])
})
export const WorkerIdentity = z.object({ workerInstanceId: z.string().uuid() })
export const WorkerRun = WorkerIdentity.extend(WorkerReceipt.shape)
export const WorkerClosed = WorkerIdentity.extend({
  closed: z.literal(true),
  outcome: z.enum(['tombstoned', 'already_tombstoned']).optional(),
  status: z.enum(['succeeded', 'failed']).optional()
})
export type WorkerRequest = z.infer<typeof WorkerRequest>
export type WorkerReceipt = z.infer<typeof WorkerReceipt>
export type WorkerOutput = z.infer<typeof WorkerOutput>
