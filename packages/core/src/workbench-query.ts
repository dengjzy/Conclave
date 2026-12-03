import {
  AttachmentId,
  MatterMedia,
  WORKBENCH_BUILTIN_FIELD_KINDS,
  WORKBENCH_PUBLICATION_FIELDS,
  WORKBENCH_RELATED_FIELD_KINDS,
  WORKBENCH_SLOT_FIELD_KINDS,
  workbenchFieldKey,
  type Matter,
  type Publication,
  type WorkbenchFieldKind,
  type WorkbenchFieldValue,
  type WorkbenchSpaceV2,
  type WorkbenchViewConfig,
  type WorkbenchViewField,
  type WorkbenchViewFilter,
  type WorkbenchViewRow
} from '@conclave/protocol'
import { Rejection } from './rejection'

const comparable = new Set<WorkbenchFieldKind>(['text', 'tags', 'stage', 'date', 'boolean', 'url'])
const groupable = new Set<WorkbenchFieldKind>(['text', 'tags', 'stage', 'date', 'boolean'])

function fieldKind(space: WorkbenchSpaceV2, field: WorkbenchViewField): WorkbenchFieldKind {
  if ('builtin' in field) return WORKBENCH_BUILTIN_FIELD_KINDS[field.builtin]
  if ('related' in field) return WORKBENCH_RELATED_FIELD_KINDS[field.related]
  const custom = space.fields.find(({ key }) => key === field.custom)
  if (!custom) throw new Rejection('saved-view-invalid-field', `Unknown field ${workbenchFieldKey(field)} in space ${space.id}`)
  return custom.type === 'tags' || custom.type === 'url' ? custom.type : 'text'
}

export function validateWorkbenchView(space: WorkbenchSpaceV2, config: WorkbenchViewConfig): void {
  const { query, layout, slots } = config
  const publications = query.dataset === 'deliveries' || layout.kind === 'calendar'
  const kindOf = (field: WorkbenchViewField) => {
    if (!publications && 'builtin' in field && WORKBENCH_PUBLICATION_FIELDS.includes(field.builtin)) {
      throw new Rejection('saved-view-invalid-field', `${workbenchFieldKey(field)} requires the deliveries dataset or a calendar layout`)
    }
    return fieldKind(space, field)
  }
  if (layout.coverRatio && layout.kind !== 'gallery') throw new Rejection('saved-view-invalid-layout', 'Cover ratio requires a gallery layout')
  if (layout.dateField && (layout.kind !== 'calendar' || kindOf(layout.dateField) !== 'date')) {
    throw new Rejection('saved-view-invalid-layout', 'Calendar date field must bind to a date')
  }
  if (layout.groupBy && (!['board', 'calendar', 'groupedList'].includes(layout.kind) || !groupable.has(kindOf(layout.groupBy)))) {
    throw new Rejection('saved-view-invalid-layout', 'Grouping requires a board, calendar or grouped list and a groupable field')
  }
  if (!['text', 'tags', 'stage', 'date'].includes(slots.title.render) || (slots.cover && slots.cover.render !== 'thumbnail')) {
    throw new Rejection('saved-view-invalid-slot', 'Titles require text, tags, stage or date and covers require a thumbnail')
  }
  for (const slot of [slots.title, slots.cover, ...slots.meta, ...slots.preview]) {
    if (!slot) continue
    const kind = kindOf(slot.field)
    if (!WORKBENCH_SLOT_FIELD_KINDS[slot.render].some(allowed => allowed === kind)) {
      throw new Rejection('saved-view-invalid-slot', `Cannot render ${workbenchFieldKey(slot.field)} as ${slot.render}`)
    }
  }
  for (const { field, op, value } of query.filters) {
    const kind = kindOf(field)
    const valid = (kind === 'date' && op === 'eq' && typeof value === 'number') ||
      (kind === 'boolean' && op === 'eq' && typeof value === 'boolean') ||
      (comparable.has(kind) && kind !== 'date' && kind !== 'boolean' && (
        op === 'in' ? Array.isArray(value) : typeof value === 'string'
      ))
    if (!valid) throw new Rejection('saved-view-invalid-filter', `Invalid ${op} condition for ${workbenchFieldKey(field)}`)
  }
  for (const { field } of query.sort) {
    if (!comparable.has(kindOf(field))) {
      throw new Rejection('saved-view-invalid-sort', `Cannot sort by ${workbenchFieldKey(field)}`)
    }
  }
}

function httpUrl(value: string | null | undefined): string | null {
  return value && /^https?:\/\//i.test(value) ? value : null
}

function attachmentPreview(matter: Matter, kind: MatterMedia['kind']): MatterMedia | null {
  for (const attachment of matter.attachments) {
    if (attachment.kind !== kind) continue
    const { id, pathOrDigest } = attachment
    const name = attachment.name.trim().slice(0, 200) || undefined
    const attachmentId = kind === 'image' && AttachmentId.safeParse(pathOrDigest).success ? pathOrDigest : undefined
    const candidate = MatterMedia.safeParse({ id, name, kind, attachmentId, url: httpUrl(pathOrDigest) ?? undefined })
    if (candidate.success) return candidate.data
  }
  return null
}

type WorkbenchData = {
  space: WorkbenchSpaceV2
  matters: Matter[]
  paths: ReadonlyMap<string, string>
  diffs: ReadonlyMap<string, string>
}

function projectMatter(data: WorkbenchData, matter: Matter): WorkbenchViewRow {
  const { space, paths, diffs } = data
  const source = matter.externalRef
  const externalUrl = httpUrl(source?.url)
  const media = (kind: MatterMedia['kind'], role: MatterMedia['role']) => matter.media.find(item => item.kind === kind && item.role === role) ??
    matter.media.find(item => item.kind === kind) ?? attachmentPreview(matter, kind)
  const directories = [...new Set([...matter.resourceIds, ...space.resourceIds].flatMap(id => {
    const path = paths.get(id)
    return path ? [path] : []
  }))]
  const values: Record<string, WorkbenchFieldValue> = {
    'builtin:title': matter.title,
    'builtin:body': matter.body,
    'builtin:kind': matter.kind,
    'builtin:stage': matter.stage,
    'builtin:tags': matter.tags,
    'builtin:updatedAt': matter.updatedAt,
    'builtin:createdAt': matter.createdAt,
    'builtin:archivedAt': matter.archivedAt,
    'builtin:triage': matter.triage,
    'builtin:sourceBinding': source?.connectorId ?? null,
    'builtin:externalKey': source?.externalKey ?? null,
    'builtin:externalUrl': externalUrl,
    'builtin:snapshot': source?.snapshotMarkdown ?? null,
    'builtin:resourceIds': matter.resourceIds,
    'builtin:paths': directories,
    'related:cover': media('image', 'cover'),
    'related:selectedCut': media('video', 'preview'),
    'related:audioPreview': media('audio', 'preview'),
    'related:scriptOutline': matter.body,
    'related:plannedChannels': [...new Set(matter.publications.map(plan => plan.channel))],
    'related:publications': matter.publications,
    'related:diffSummary': diffs.get(matter.id) ?? null,
    'related:links': [...new Set([externalUrl, ...matter.publications.map(plan => plan.externalUrl)].filter(link => link != null))]
  }
  for (const { key, type } of space.fields) {
    const value = Object.hasOwn(matter.customFields, key) ? matter.customFields[key] : undefined
    values[`custom:${key}`] = value === undefined ? null
      : type === 'tags' ? value.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean)
      : type === 'url' ? httpUrl(value) : value
  }
  return { id: matter.id, matterId: matter.id, values }
}

function projectPublication(row: WorkbenchViewRow, plan: Publication): WorkbenchViewRow {
  return {
    ...row,
    id: `${row.id}/${plan.id}`,
    publicationId: plan.id,
    values: {
      ...row.values,
      'builtin:title': plan.titleOverride ?? row.values['builtin:title'] ?? null,
      'builtin:scheduledAt': plan.scheduledAt ?? null,
      'builtin:publicationChannel': plan.channel,
      'builtin:publicationStatus': plan.status,
      'builtin:publicationAccount': plan.account ?? null,
      'builtin:assetVersion': plan.assetVersion ?? null,
      'builtin:publicationUrl': plan.externalUrl ?? null
    }
  }
}

function valueMatches(actual: WorkbenchFieldValue | undefined, { op, value }: WorkbenchViewFilter): boolean {
  const strings = typeof actual === 'string' ? [actual] : Array.isArray(actual) ? actual.filter(entry => typeof entry === 'string') : []
  if (op === 'contains' && typeof value === 'string') return strings.some(entry => entry.toLowerCase().includes(value.toLowerCase()))
  if (op === 'in' && Array.isArray(value)) return strings.some(entry => value.includes(entry))
  return typeof value === 'string' ? strings.includes(value) : actual === value
}

function sortValue(value: WorkbenchFieldValue | undefined): string | number | boolean | null {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return Array.isArray(value) && value.length > 0 && value.every(entry => typeof entry === 'string') ? value.join(' ') : null
}

export function queryWorkbench(data: WorkbenchData, { query, layout }: WorkbenchViewConfig, countOnly = false) {
  const needle = query.keyword?.trim().toLowerCase()
  const predicates = query.filters.map(filter => ({ key: workbenchFieldKey(filter.field), filter }))
  const order = query.sort.map(({ field, direction }) => ({ key: workbenchFieldKey(field), direction }))
  const rows: WorkbenchViewRow[] = []
  let count = 0
  for (const matter of data.matters) {
    if (matter.archivedAt !== null) continue
    if (query.dataset === 'sources' && (matter.externalRef
      ? data.space.sourceBindings !== null && !data.space.sourceBindings.includes(matter.externalRef.connectorId)
      : !matter.triage)) continue
    const base = projectMatter(data, matter)
    const projected = query.dataset === 'deliveries' || (layout.kind === 'calendar' && matter.publications.length)
      ? matter.publications.map(plan => projectPublication(base, plan)) : [base]
    for (const row of projected) {
      if (needle && ![matter.title, matter.body, row.values['builtin:title'], matter.externalRef?.externalKey]
        .some(text => typeof text === 'string' && text.toLowerCase().includes(needle))) continue
      if (!predicates.every(({ key, filter }) => valueMatches(row.values[key], filter))) continue
      count++
      if (!countOnly) rows.push(row)
    }
  }
  rows.sort((a, b) => {
    for (const { key, direction } of order) {
      const left = sortValue(a.values[key])
      const right = sortValue(b.values[key])
      if (left === right) continue
      if (left === null) return 1
      if (right === null) return -1
      const comparison = typeof left === 'string' && typeof right === 'string'
        ? left.localeCompare(right, undefined, { numeric: true }) : Number(left) - Number(right)
      if (comparison) return direction === 'asc' ? comparison : -comparison
    }
    return a.id.localeCompare(b.id)
  })
  return { rows, count }
}
