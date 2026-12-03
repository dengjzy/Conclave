import { z } from 'zod'
import { MatterAttachment } from './artifact'
import { MatterMediaList, PublicationList } from './matter-media'

export const MatterTags = z.array(z.string().trim().min(1).max(80)).max(50)
export const DEFAULT_MATTER_KIND = 'item'

export const Matter = z.object({
  id: z.string().uuid(),
  spaceId: z.string(),
  kind: z.string().min(1).max(48).default(DEFAULT_MATTER_KIND),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(100_000).default(''),
  stage: z.string(),
  triage: z.boolean().default(false),
  resourceIds: z.array(z.string().uuid()).default([]),
  attachments: z.array(MatterAttachment).default([]),
  tags: MatterTags.default([]),
  media: MatterMediaList.default([]),
  publications: PublicationList.default([]),
  customFields: z.record(z.string(), z.string()).default({}),
  externalRef: z
    .object({
      connectorId: z.string(),
      externalKey: z.string(),
      url: z.string().max(2000).nullable(),
      snapshotMarkdown: z.string().max(50_000).nullable(),
      fetchedAt: z.number()
    })
    .nullable()
    .default(null),
  archivedAt: z.number().nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number()
})

export type Matter = z.infer<typeof Matter>
