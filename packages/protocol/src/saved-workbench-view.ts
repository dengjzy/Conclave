import { z } from 'zod'
import { AgentKind } from './agent'
import { Node } from './execution-node'
import { MatterMedia, PublicationList } from './matter-media'
import { WorkbenchField, SpaceId } from './workbench'

export const WorkbenchBuiltinField = z.enum([
  'title', 'body', 'kind', 'stage', 'tags', 'updatedAt', 'createdAt', 'archivedAt', 'triage',
  'sourceBinding', 'externalKey', 'externalUrl', 'snapshot', 'resourceIds', 'paths',
  'scheduledAt', 'publicationChannel', 'publicationStatus', 'publicationAccount', 'assetVersion', 'publicationUrl'
])
export type WorkbenchBuiltinField = z.infer<typeof WorkbenchBuiltinField>

export const WORKBENCH_PUBLICATION_FIELDS: readonly WorkbenchBuiltinField[] = [
  'scheduledAt', 'publicationChannel', 'publicationStatus', 'publicationAccount', 'assetVersion', 'publicationUrl'
]

export const WorkbenchRelatedField = z.enum([
  'cover', 'selectedCut', 'audioPreview', 'scriptOutline', 'plannedChannels', 'publications', 'diffSummary', 'links'
])
export type WorkbenchRelatedField = z.infer<typeof WorkbenchRelatedField>

export const WorkbenchViewField = z.union([
  z.strictObject({ builtin: WorkbenchBuiltinField }),
  z.strictObject({ related: WorkbenchRelatedField }),
  z.strictObject({ custom: WorkbenchField.shape.key })
])
export type WorkbenchViewField = z.infer<typeof WorkbenchViewField>

export function workbenchFieldKey(field: WorkbenchViewField): string {
  if ('builtin' in field) return `builtin:${field.builtin}`
  if ('related' in field) return `related:${field.related}`
  return `custom:${field.custom}`
}

export type WorkbenchFieldKind = 'text' | 'tags' | 'stage' | 'date' | 'boolean' | 'url' | 'media' | 'publications'

export const WORKBENCH_BUILTIN_FIELD_KINDS = {
  title: 'text', body: 'text', kind: 'text', stage: 'stage', tags: 'tags',
  updatedAt: 'date', createdAt: 'date', archivedAt: 'date', triage: 'boolean',
  sourceBinding: 'text', externalKey: 'text', externalUrl: 'url', snapshot: 'text', resourceIds: 'tags', paths: 'tags',
  scheduledAt: 'date', publicationChannel: 'text', publicationStatus: 'stage', publicationAccount: 'text',
  assetVersion: 'text', publicationUrl: 'url'
} as const satisfies Record<WorkbenchBuiltinField, WorkbenchFieldKind>

export const WORKBENCH_RELATED_FIELD_KINDS = {
  cover: 'media', selectedCut: 'media', audioPreview: 'media', scriptOutline: 'text',
  plannedChannels: 'tags', publications: 'publications', diffSummary: 'text', links: 'tags'
} as const satisfies Record<WorkbenchRelatedField, WorkbenchFieldKind>

const FilterText = z.string().trim().min(1).max(4096)
export const WorkbenchViewFilter = z.discriminatedUnion('op', [
  z.object({ field: WorkbenchViewField, op: z.literal('eq'), value: z.union([FilterText, z.number(), z.boolean()]) }),
  z.object({ field: WorkbenchViewField, op: z.literal('in'), value: z.array(FilterText).min(1).max(50) }),
  z.object({ field: WorkbenchViewField, op: z.literal('contains'), value: FilterText })
])
export type WorkbenchViewFilter = z.infer<typeof WorkbenchViewFilter>

export const WorkbenchDataset = z.enum(['matters', 'sources', 'deliveries'])
export type WorkbenchDataset = z.infer<typeof WorkbenchDataset>

export const WorkbenchViewQuery = z.object({
  dataset: WorkbenchDataset,
  filters: z.array(WorkbenchViewFilter).max(25).default([]),
  sort: z.array(z.object({ field: WorkbenchViewField, direction: z.enum(['asc', 'desc']) })).max(8).default([]),
  keyword: z.string().trim().max(500).optional()
})
export type WorkbenchViewQuery = z.infer<typeof WorkbenchViewQuery>

export const WorkbenchLayoutKind = z.enum(['table', 'board', 'gallery', 'calendar', 'groupedList'])
export type WorkbenchLayoutKind = z.infer<typeof WorkbenchLayoutKind>

export const WorkbenchViewLayout = z.object({
  kind: WorkbenchLayoutKind,
  density: z.enum(['compact', 'comfortable']).default('comfortable'),
  coverRatio: z.enum(['16:9', '4:3', '1:1']).optional(),
  groupBy: WorkbenchViewField.optional(),
  dateField: WorkbenchViewField.optional()
})
export type WorkbenchViewLayout = z.infer<typeof WorkbenchViewLayout>

export const WorkbenchSlotRender = z.enum(['text', 'tags', 'stage', 'date', 'thumbnail', 'videoPreview', 'outline', 'diffSummary', 'links', 'publications'])
export type WorkbenchSlotRender = z.infer<typeof WorkbenchSlotRender>

export const WORKBENCH_SLOT_FIELD_KINDS: Record<WorkbenchSlotRender, readonly WorkbenchFieldKind[]> = {
  text: ['text', 'stage', 'boolean', 'url'],
  tags: ['tags', 'text', 'stage'],
  stage: ['stage'],
  date: ['date'],
  thumbnail: ['media'],
  videoPreview: ['media'],
  outline: ['text'],
  diffSummary: ['text'],
  links: ['url', 'tags'],
  publications: ['publications']
}

export const WorkbenchViewSlot = z.object({ render: WorkbenchSlotRender, field: WorkbenchViewField })
export type WorkbenchViewSlot = z.infer<typeof WorkbenchViewSlot>

export const WorkbenchViewSlots = z.object({
  title: WorkbenchViewSlot.default({ render: 'text', field: { builtin: 'title' } }),
  cover: WorkbenchViewSlot.optional(),
  meta: z.array(WorkbenchViewSlot).max(16).default([]),
  preview: z.array(WorkbenchViewSlot).max(16).default([])
})
export type WorkbenchViewSlots = z.infer<typeof WorkbenchViewSlots>

const identity = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/)
const revision = z.number().int().positive()
const name = z.string().trim().min(1).max(100)
const timestamp = z.number().int().nonnegative()

export const WorkbenchViewConfig = z.object({
  query: WorkbenchViewQuery,
  layout: WorkbenchViewLayout,
  slots: WorkbenchViewSlots,
  launchRecipeId: identity.nullable().optional()
})
export type WorkbenchViewConfig = z.infer<typeof WorkbenchViewConfig>

export const SavedWorkbenchView = WorkbenchViewConfig.extend({
  schemaVersion: z.literal(1),
  id: identity,
  spaceId: SpaceId,
  revision,
  name,
  nameEn: name.optional(),
  createdAt: timestamp,
  updatedAt: timestamp
})
export type SavedWorkbenchView = z.infer<typeof SavedWorkbenchView>

export const LaunchRecipe = z.object({
  id: identity,
  spaceId: SpaceId,
  revision,
  name,
  preferredLayout: z.enum(['tiled', 'room']),
  defaultAgent: AgentKind.nullable().optional(),
  recommendedNodeId: Node.shape.id.nullable().optional(),
  toolkitBundleIds: z.array(z.string().trim().min(1).max(120)).max(32).default([]),
  note: z.string().trim().max(1000).optional(),
  createdAt: timestamp.optional(),
  updatedAt: timestamp.optional()
})
export type LaunchRecipe = z.infer<typeof LaunchRecipe>

export const WorkbenchFieldValue = z.union([
  z.string(), z.number(), z.boolean(), z.null(), z.array(z.string()), MatterMedia, PublicationList
])
export type WorkbenchFieldValue = z.infer<typeof WorkbenchFieldValue>

export const WorkbenchViewRow = z.object({
  id: z.string().min(1),
  matterId: z.string().uuid().nullable(),
  publicationId: PublicationList.element.shape.id.optional(),
  values: z.record(z.string(), WorkbenchFieldValue)
})
export type WorkbenchViewRow = z.infer<typeof WorkbenchViewRow>

export function workbenchViewLayout(kind: WorkbenchLayoutKind, density: WorkbenchViewLayout['density'] = 'comfortable'): WorkbenchViewLayout {
  switch (kind) {
    case 'board': return { kind, density, groupBy: { builtin: 'stage' } }
    case 'gallery': return { kind, density, coverRatio: '16:9' }
    case 'calendar': return { kind, density, dateField: { builtin: 'scheduledAt' } }
    case 'groupedList': return { kind, density, groupBy: { builtin: 'sourceBinding' } }
    case 'table': return { kind, density }
  }
}
