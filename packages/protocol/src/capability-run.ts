import { z } from 'zod'

export const MAX_WORKBENCH_AUDIO_BYTES = 2 * 1024 * 1024

export const AudioWavBase64 = z.string().max(4 * Math.ceil(MAX_WORKBENCH_AUDIO_BYTES / 3)).refine((value) => {
  if (value.length < 60 || value.length > 4 * Math.ceil(MAX_WORKBENCH_AUDIO_BYTES / 3) ||
    value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false
  const bytes = value.length * 3 / 4 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
  const header = atob(value.slice(0, 16))
  return bytes <= MAX_WORKBENCH_AUDIO_BYTES && header.startsWith('RIFF') && header.endsWith('WAVE')
}, 'Expected a base64 WAV of at most 2 MiB')

export const CapabilityAction = z.object({
  id: z.string().max(64).regex(/^[a-z][a-z0-9._-]*$/),
  title: z.string().trim().min(1).max(80),
  capability: z.literal('audio.transcribe.v1')
})
export type CapabilityAction = z.infer<typeof CapabilityAction>
export const CapabilityActionRef = z.union([CapabilityAction.shape.id, z.string().max(185).regex(/^[a-z][a-z0-9.-]*:[a-z][a-z0-9._-]{0,63}$/)])

export const NodeRunInput = z.object({ capability: CapabilityAction.shape.capability, audioBase64: AudioWavBase64 }).strict()
export type NodeRunInput = z.infer<typeof NodeRunInput>

export const TranscriptSegment = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(4000)
}).refine((segment) => segment.endMs >= segment.startMs)
export type TranscriptSegment = z.infer<typeof TranscriptSegment>

const transcript = z.array(TranscriptSegment).max(512).refine((entries) =>
  entries.every((entry, index) => index === 0 || entry.startMs >= entries[index - 1]!.startMs))

export const NodeRunResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('running') }),
  z.object({ status: z.literal('succeeded'), segments: transcript }),
  z.object({ status: z.literal('failed'), error: z.string().min(1).max(2000) })
])
export type NodeRunResult = z.infer<typeof NodeRunResult>

export const CapabilityRun = z.object({
  id: z.string().uuid(),
  taskId: z.string().min(1),
  actionId: CapabilityActionRef,
  nodeId: z.string().min(1),
  nodeLabel: z.string().min(1),
  status: z.enum(['queued', 'running', 'unreachable', 'succeeded', 'failed']),
  segments: transcript.optional(),
  error: z.string().max(2000).optional(),
  createdAt: z.number().int().nonnegative(),
  reviewedAt: z.number().int().nonnegative().optional()
})
export type CapabilityRun = z.infer<typeof CapabilityRun>
