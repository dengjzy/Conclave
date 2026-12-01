import { z } from 'zod'
import { WorkflowDefinition } from './workflow'

export const RunStatus = z.enum([
  'queued',
  'running',
  'waiting_peer',
  'waiting_node',
  'waiting_verification',
  'waiting_human',
  'succeeded',
  'failed',
  'cancelled'
])

export const PeerState = z.enum(['active', 'idle', 'done'])

export const StepRun = z.object({
  id: z.string().uuid(),
  runId: z.string().uuid(),
  spaceId: z.string(),
  stepKey: z.string(),
  laneKey: z.string().nullable().default(null),
  attempt: z.number().int().positive(),
  status: RunStatus,
  peerId: z
    .string()
    .regex(/^[a-z][a-z0-9._-]{0,63}$/)
    .nullable()
    .default(null),
  peerState: PeerState.nullable().default(null),
  hostNodeId: z.string(),
  leaseNodeIds: z.array(z.string()).default([]),
  conversationId: z.string().uuid().nullable().default(null),
  externalRunId: z.string().nullable().default(null),
  workerInstanceId: z.string().nullable().default(null),
  nodeVerificationPending: z.boolean().default(false),
  humanPending: z.boolean().default(false),
  inputDigests: z.record(z.string(), z.string()).default({}),
  approvedGateDigests: z.record(z.string(), z.string()).default({}),
  exitCode: z.number().int().nullable().default(null),
  outputSummary: z.string().max(16_000).nullable().default(null),
  error: z.string().max(4000).nullable().default(null),
  startedAt: z.number().nullable().default(null),
  endedAt: z.number().nullable().default(null)
})

export const WorkRun = z.object({
  id: z.string().uuid(),
  spaceId: z.string(),
  matterId: z.string().uuid().nullable(),
  workflowId: z.string(),
  workflowSnapshot: WorkflowDefinition,
  requestId: z.string(),
  triggerId: z.string().uuid().nullable().default(null),
  status: RunStatus,
  currentStepKey: z.string().nullable().default(null),
  maxHops: z.number().int().min(1).max(50).default(12),
  hopsUsed: z.number().int().nonnegative().default(0),
  createdAt: z.number(),
  updatedAt: z.number()
})

export const PeerMessageStatus = z.enum(['queued', 'delivering', 'delivered', 'uncertain', 'rejected', 'dropped'])

export const PeerMessage = z.object({
  id: z.string().uuid(),
  runId: z.string().uuid(),
  spaceId: z.string(),
  fromStepRunId: z.string().uuid(),
  fromPeer: z.string(),
  toPeer: z.string(),
  toStepRunId: z.string().uuid(),
  hopNumber: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(120),
  requestFingerprint: z.string().min(1).max(128),
  body: z.string().trim().min(1).max(20_000),
  artifactIds: z.array(z.string().uuid()).max(16).default([]),
  publishedArtifactIds: z.array(z.string().uuid()).max(16).default([]),
  deliveredStageId: z.string().uuid().nullable().default(null),
  status: PeerMessageStatus,
  error: z.string().max(1000).nullable().default(null),
  createdAt: z.number(),
  deliveredAt: z.number().nullable().default(null)
})

export type RunStatus = z.infer<typeof RunStatus>
export type PeerState = z.infer<typeof PeerState>
export type StepRun = z.infer<typeof StepRun>
export type WorkRun = z.infer<typeof WorkRun>
export type PeerMessageStatus = z.infer<typeof PeerMessageStatus>
export type PeerMessage = z.infer<typeof PeerMessage>

export const WorktreeAllocation = z.object({
  id: z.string().uuid(),
  runId: z.string().uuid(),
  stepRunId: z.string().uuid(),
  spaceId: z.string(),
  resourceId: z.string().uuid(),
  nodeId: z.string(),
  worktreePath: z.string().min(1),
  branch: z.string().min(1),
  baseCommit: z.string().min(1),
  createdAt: z.number()
})
export type WorktreeAllocation = z.infer<typeof WorktreeAllocation>
