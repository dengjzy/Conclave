import { z } from 'zod'
import { AttachmentId } from './attachments'

const WebUrl = z.url({ protocol: /^https?$/ }).max(4096)
const RecordId = z.string().trim().min(1).max(120)

export const MatterMedia = z.object({
  id: RecordId,
  kind: z.enum(['image', 'video', 'audio']),
  name: z.string().trim().min(1).max(200).optional(),
  url: WebUrl.optional(),
  attachmentId: AttachmentId.optional(),
  posterUrl: WebUrl.optional(),
  cues: z.array(z.object({ seconds: z.number().int().min(0).max(86400), title: z.string().trim().min(1).max(120) }))
    .max(200).refine(rows => new Set(rows.map(row => row.seconds)).size === rows.length, 'Duplicate cue time').optional(),
  role: z.enum(['cover', 'preview']).optional()
}).refine((media) => media.url !== undefined || media.attachmentId !== undefined, 'A media preview needs a URL or an attachment')
  .refine((media) => media.attachmentId === undefined || media.kind === 'image', 'Only images can reference the attachment store')
export type MatterMedia = z.infer<typeof MatterMedia>

export const PublicationStatus = z.enum(['draft', 'review', 'scheduled', 'published'])
export type PublicationStatus = z.infer<typeof PublicationStatus>

export const Publication = z.object({
  id: RecordId,
  channel: z.string().trim().min(1).max(120),
  titleOverride: z.string().trim().min(1).max(200).optional(),
  assetVersion: z.string().trim().min(1).max(120).optional(),
  scheduledAt: z.number().int().nonnegative().max(8_640_000_000_000_000).optional(),
  status: PublicationStatus,
  account: z.string().trim().min(1).max(120).optional(),
  externalUrl: WebUrl.optional()
})
export type Publication = z.infer<typeof Publication>

export const MatterMediaList = z.array(MatterMedia).max(50)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Duplicate media id')
export const PublicationList = z.array(Publication).max(100)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Duplicate publication id')
