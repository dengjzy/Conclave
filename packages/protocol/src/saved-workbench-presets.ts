import { GENERAL_TEMPLATE_ID } from './workbench'
import { workbenchViewLayout, type WorkbenchViewConfig, type WorkbenchLayoutKind, type WorkbenchViewSlots } from './saved-workbench-view'

type ViewPreset = WorkbenchViewConfig & { name: string; nameEn: string }

const title = { field: { builtin: 'title' }, render: 'text' } as const
const stage = { field: { builtin: 'stage' }, render: 'stage' } as const
const cover = { field: { related: 'cover' }, render: 'thumbnail' } as const
const publications = { field: { related: 'publications' }, render: 'publications' } as const
const basicSlots: WorkbenchViewSlots = {
  title,
  meta: [stage, { field: { builtin: 'externalKey' }, render: 'text' }, { field: { builtin: 'updatedAt' }, render: 'date' }],
  preview: [
    { field: { builtin: 'snapshot' }, render: 'outline' },
    { field: { builtin: 'body' }, render: 'outline' },
    { field: { related: 'links' }, render: 'links' },
    publications
  ]
}
const mediaSlots: WorkbenchViewSlots = {
  title, cover,
  meta: [{ field: { related: 'plannedChannels' }, render: 'tags' }, stage],
  preview: [
    cover,
    { field: { related: 'selectedCut' }, render: 'videoPreview' },
    { field: { related: 'audioPreview' }, render: 'videoPreview' },
    { field: { related: 'scriptOutline' }, render: 'outline' },
    { field: { builtin: 'snapshot' }, render: 'outline' },
    publications
  ]
}

function preset(name: string, nameEn: string, kind: WorkbenchLayoutKind, slots = basicSlots): ViewPreset {
  return {
    name, nameEn, layout: workbenchViewLayout(kind), slots,
    query: {
      dataset: kind === 'calendar' ? 'deliveries' : 'matters', filters: [],
      sort: kind === 'calendar'
        ? [{ field: { builtin: 'scheduledAt' }, direction: 'asc' }]
        : [{ field: { builtin: 'updatedAt' }, direction: 'desc' }]
    }
  }
}

const general = [preset('全部事项', 'All matters', 'table'), preset('看板', 'Board', 'board')]
const presets = new Map<string, readonly ViewPreset[]>([
  [GENERAL_TEMPLATE_ID, general],
  ['engineering', [
    preset('全部事项', 'All matters', 'table'), preset('看板', 'Board', 'board'),
    preset('表格', 'Table', 'table', {
      ...basicSlots,
      meta: [{ field: { builtin: 'sourceBinding' }, render: 'text' }, ...basicSlots.meta]
    })
  ]],
  ['content-studio', [
    preset('选题画廊', 'Topic gallery', 'gallery', mediaSlots),
    preset('制作看板', 'Production board', 'board', mediaSlots),
    preset('发布排期', 'Publishing schedule', 'calendar', {
      ...mediaSlots,
      meta: [
        { field: { builtin: 'publicationChannel' }, render: 'text' },
        { field: { builtin: 'assetVersion' }, render: 'text' },
        { field: { builtin: 'publicationStatus' }, render: 'stage' },
        { field: { builtin: 'scheduledAt' }, render: 'date' }
      ]
    })
  ]]
])

export function savedWorkbenchViewPresets(templateId: string): readonly ViewPreset[] {
  return presets.get(templateId) ?? general
}
