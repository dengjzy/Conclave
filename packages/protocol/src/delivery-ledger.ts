import { z } from 'zod'
import { Publication } from './matter-media'
import { SpaceId } from './workbench'

export const MANUAL_DELIVERY_TARGET_ID = 'a08441d2-c93f-4b79-996b-66ef0f940065'
export const DeliveryKind = z.enum(['issue_tracker_comment', 'git_commit', 'pr_review', 'channel_publish', 'local_archive'])
export const DeliveryStatus = z.enum(['draft', 'preview', 'sent', 'verified', 'failed'])
const label = z.string().trim().min(1).max(200)
const url = z.url({ protocol: /^https?$/ }).max(4096).refine(value => {
  if (!URL.canParse(value)) return false
  const parsed = new URL(value)
  return !parsed.username && !parsed.password
}, 'Use a URL without embedded credentials')
export const DeliveryRoute = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('manual'), url: url.optional() }),
  z.object({ mode: z.literal('webhook'), url }),
  z.object({ mode: z.literal('archive'), resourceId: z.string().uuid() })
])
export const DeliveryTarget = z.object({
  id: z.string().uuid(), spaceId: SpaceId, name: label, kind: DeliveryKind, account: label.optional(),
  route: DeliveryRoute, template: z.string().max(10000).default(''), requireReceipt: z.boolean().default(true)
})
export const DeliveryMaterial = z.object({
  id: z.string().min(1).max(240), kind: z.enum(['summary', 'diff', 'test', 'media', 'artifact']),
  title: label, text: z.string().max(32000), digest: z.string().max(128).optional()
})
export const DeliveryReceipt = z.object({
  url: url.optional(), commitSha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i).optional(),
  externalId: label.optional(), archivePath: z.string().max(4096).optional()
})
export const DeliveryRecord = z.object({
  id: z.string().uuid(), spaceId: SpaceId, matterId: z.string().uuid(), matterTitle: label,
  publicationId: z.string().max(120).optional(), publication: Publication.optional(), target: DeliveryTarget,
  archiveDirectory: z.string().max(4096).optional(),
  idempotencyKey: z.string(), correlationId: z.string(), status: DeliveryStatus,
  body: z.string().max(100000), materials: z.array(DeliveryMaterial).max(32), receipt: DeliveryReceipt.optional(),
  error: z.string().max(1000).optional(), reconcile: z.boolean().default(false), createdAt: z.number(), updatedAt: z.number()
})
export type DeliveryTarget = z.infer<typeof DeliveryTarget>
export type DeliveryMaterial = z.infer<typeof DeliveryMaterial>
export type DeliveryRecord = z.infer<typeof DeliveryRecord>
export type DeliveryReceipt = z.infer<typeof DeliveryReceipt>
export const DeliveryInbound = z.object({
  spaceId: SpaceId, sourceId: z.string().min(1).max(200), eventId: z.string().min(1).max(240),
  title: label, body: z.string().max(50000).optional(), correlationId: z.string().max(240).optional(),
  triggerId: z.string().uuid().optional()
})
const space = z.object({ spaceId: SpaceId })
const matter = space.extend({ matterId: z.string().uuid() })
const record = space.extend({ id: z.string().uuid() })
const revision = record.extend({ idempotencyKey: z.string().min(1).max(100) })
export const deliveryRpcMethods = {
  'deliveries.list': { params: space.extend({ matterId: matter.shape.matterId.optional() }), result: z.array(DeliveryRecord) },
  'deliveries.targets': { params: space, result: z.array(DeliveryTarget) },
  'deliveries.saveTarget': { params: DeliveryTarget.partial({ id: true }), result: DeliveryTarget },
  'deliveries.removeTarget': { params: record, result: z.object({ ok: z.literal(true) }) },
  'deliveries.materials': { params: matter, result: z.array(DeliveryMaterial) },
  'deliveries.draft': {
    params: matter.extend({ editing: revision.omit({ spaceId: true }).optional(), publicationId: DeliveryRecord.shape.publicationId, targetId: DeliveryTarget.shape.id,
      body: DeliveryRecord.shape.body, materialIds: z.array(DeliveryMaterial.shape.id).max(32) }),
    result: DeliveryRecord
  },
  'deliveries.preview': { params: revision, result: DeliveryRecord },
  'deliveries.confirm': { params: revision, result: DeliveryRecord },
  'deliveries.backfill': { params: revision.extend({ url }), result: DeliveryRecord },
  'deliveries.ingest': { params: DeliveryInbound,
    result: z.object({ outcome: z.enum(['accepted', 'duplicate', 'ignored_echo']), matterId: z.string().uuid().optional() }) }
}
