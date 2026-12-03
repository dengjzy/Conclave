import { z } from 'zod'

export const StepOutputName = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,47}$/)

export const MatterAttachment = z.object({
  id: z.string(),
  kind: z.enum(['image', 'audio', 'video', 'log', 'file']),
  name: z.string().max(260),
  mimeType: z.string().max(120).optional(),
  pathOrDigest: z.string(),
  byteSize: z.number().int().nonnegative(),
  untrusted: z.boolean().default(false)
})

export const Artifact = z
  .object({
    id: z.string().uuid(),
    spaceId: z.string(),
    matterId: z.string().uuid().nullable().default(null),
    runId: z.string().uuid().nullable().default(null),
    stepRunId: z.string().uuid().nullable().default(null),
    nodeId: z.string().default('local'),
    workspaceTabId: z.string().min(1).max(120).optional(),
    outputName: StepOutputName.default('default'),
    revision: z.number().int().positive().default(1),
    kind: z.enum([
      'file',
      'folder',
      'media',
      'media_bundle',
      'git_branch',
      'git_commit',
      'diff_summary',
      'log_bundle',
      'transcript',
      'report',
      'json'
    ]),
    title: z.string().max(200),
    uriOrPath: z.string().max(4096),
    digest: z.string().max(128).nullable().default(null),
    metadata: z.record(z.string(), z.unknown()).default({}),
    createdAt: z.number()
  })
  .refine(
    (artifact) =>
      (artifact.matterId !== null || artifact.runId !== null ||
        (artifact.workspaceTabId !== undefined && (artifact.kind === 'media' || artifact.kind === 'media_bundle'))) &&
      (artifact.stepRunId === null || artifact.runId !== null),
    'Artifact must have a matter, run or media workspace owner, and stepRunId requires runId'
  )

export type StepOutputName = z.infer<typeof StepOutputName>
export type MatterAttachment = z.infer<typeof MatterAttachment>
export type Artifact = z.infer<typeof Artifact>
