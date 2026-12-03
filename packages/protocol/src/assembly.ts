import { z } from 'zod'
import { SpaceId } from './workbench'

const scope = z.object({ spaceId: SpaceId })
const ref = scope.extend({ id: z.string().uuid() })
const source = scope.extend({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['github', 'gitlab', 'rss', 'webhook']),
  url: z.url({ protocol: /^https?$/ }).max(2048).nullable(),
  intervalMinutes: z.number().int().min(1).max(10_080),
  enabled: z.boolean(),
  triggerId: z.string().uuid().nullable().default(null)
})
export const IntakeSource = source.extend({
  id: z.string().uuid(), cursor: z.string().nullable(), checkedAt: z.number().nullable(),
  error: z.string().nullable(), revision: z.number().int().positive()
})
export type IntakeSource = z.infer<typeof IntakeSource>
export const IntakeEvent = z.object({
  eventId: z.string().min(1).max(500), title: z.string().trim().min(1).max(500),
  body: z.string().max(100_000).optional(), correlationId: z.string().max(500).optional()
})

const prune = z.object({ retentionDays: z.number().int().min(7).max(3650) })
const bytes = z.number().int().nonnegative()
export const assemblyRpcMethods = {
  'intake.list': { params: scope, result: z.array(IntakeSource) },
  'intake.save': { params: source.extend({ id: z.string().uuid().optional(), revision: z.number().int().optional() }), result: IntakeSource },
  'intake.remove': { params: ref, result: z.object({ ok: z.literal(true) }) },
  'intake.check': { params: ref, result: IntakeSource },
  'intake.webhookKey': { params: ref, result: z.object({ key: z.string() }) },
  'sessionImports.prunePreview': { params: prune, result: z.object({ count: bytes, bytes, fingerprint: z.string() }) },
  'sessionImports.prune': { params: prune.extend({ fingerprint: z.string().length(64) }), result: z.object({ removed: bytes, bytes }) }
}
