import {
  WORKBENCH_BUILTIN_FIELD_KINDS, WORKBENCH_PUBLICATION_FIELDS, WORKBENCH_RELATED_FIELD_KINDS, WorkbenchBuiltinField, WorkbenchRelatedField,
  type SavedWorkbenchView, type WorkbenchDataset, type WorkbenchFieldKind, type WorkbenchLayoutKind, type WorkbenchSpaceV2, type WorkbenchViewField
} from '@conclave/protocol'
import { getLocale, t, type MessageKey } from './i18n'

const builtinLabels = {
  title: 'SavedViews.title', body: 'SavedViews.body', kind: 'SavedViews.kind', stage: 'SavedViews.stage',
  tags: 'SavedViews.tags', updatedAt: 'SavedViews.modified', createdAt: 'SavedViews.created', archivedAt: 'SavedViews.archived',
  triage: 'SavedViews.triage', sourceBinding: 'SavedViews.source', externalKey: 'SavedViews.externalKey',
  externalUrl: 'SavedViews.externalUrl', snapshot: 'SavedViews.snapshot', resourceIds: 'SavedViews.resourceIds', paths: 'SavedViews.directory',
  scheduledAt: 'SavedViews.schedule', publicationChannel: 'SavedViews.channel', publicationStatus: 'SavedViews.status',
  publicationAccount: 'SavedViews.account', assetVersion: 'SavedViews.assetVersion', publicationUrl: 'SavedViews.externalUrl'
} satisfies Record<WorkbenchBuiltinField, MessageKey>

const relatedLabels = {
  cover: 'SavedViews.cover', selectedCut: 'SavedViews.videoPreview', audioPreview: 'SavedViews.audio',
  scriptOutline: 'SavedViews.outline', plannedChannels: 'SavedViews.channels', publications: 'SavedViews.publications',
  diffSummary: 'SavedViews.diffSummary', links: 'SavedViews.links'
} satisfies Record<WorkbenchRelatedField, MessageKey>

export function savedViewName(view: Pick<SavedWorkbenchView, 'name' | 'nameEn'>): string {
  return getLocale() === 'en' ? view.nameEn ?? view.name : view.name
}

export function workbenchFieldLabel(field: WorkbenchViewField, space: Pick<WorkbenchSpaceV2, 'fields'>): string {
  if ('builtin' in field) return t(builtinLabels[field.builtin])
  if ('related' in field) return t(relatedLabels[field.related])
  const definition = space.fields.find(entry => entry.key === field.custom)
  return (getLocale() === 'en' ? definition?.translations?.en?.label : undefined) ?? definition?.label ?? field.custom
}

export function workbenchFieldKind(field: WorkbenchViewField, space: Pick<WorkbenchSpaceV2, 'fields'>): WorkbenchFieldKind {
  if ('builtin' in field) return WORKBENCH_BUILTIN_FIELD_KINDS[field.builtin]
  if ('related' in field) return WORKBENCH_RELATED_FIELD_KINDS[field.related]
  const type = space.fields.find(entry => entry.key === field.custom)?.type
  return type === 'url' || type === 'tags' ? type : 'text'
}

export function workbenchFields(space: Pick<WorkbenchSpaceV2, 'fields'>, dataset: WorkbenchDataset, layout: WorkbenchLayoutKind): WorkbenchViewField[] {
  const publications = dataset === 'deliveries' || layout === 'calendar'
  return [
    ...WorkbenchBuiltinField.options.filter(field => publications || !WORKBENCH_PUBLICATION_FIELDS.some(key => key === field)).map(builtin => ({ builtin })),
    ...WorkbenchRelatedField.options.map(related => ({ related })),
    ...space.fields.map(field => ({ custom: field.key }))
  ]
}

export function workbenchLayoutLabel(kind: WorkbenchLayoutKind): string {
  return kind === 'board' ? t('Matter.viewBoard') : t(`SavedViews.${kind}`)
}

export function workbenchDate(ms: number, time = true): string {
  if (Number.isNaN(new Date(ms).getTime())) return String(ms)
  return new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}) }).format(ms)
}
