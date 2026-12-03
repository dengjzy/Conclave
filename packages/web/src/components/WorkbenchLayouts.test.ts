import { expect, it } from 'vitest'
import {
  WorkbenchViewConfig, WorkbenchViewRow, workbenchViewLayout, type WorkbenchLayoutKind, type WorkbenchViewRow as Row
} from '@conclave/protocol'
import { id, render, space } from '../../test/workbench-fixture'
import { InspectorSlots, WorkbenchLayout } from './WorkbenchLayouts'

const config = WorkbenchViewConfig.parse({
  query: { dataset: 'matters' }, layout: workbenchViewLayout('gallery'),
  slots: {
    title: { field: { custom: 'headline' }, render: 'text' },
    cover: { field: { related: 'cover' }, render: 'thumbnail' },
    meta: [{ field: { related: 'plannedChannels' }, render: 'tags' }, { field: { builtin: 'stage' }, render: 'stage' }],
    preview: [
      { field: { related: 'scriptOutline' }, render: 'outline' },
      { field: { related: 'selectedCut' }, render: 'videoPreview' },
      { field: { related: 'publications' }, render: 'publications' }
    ]
  }
})
const topic = WorkbenchViewRow.parse({ id: id(20), matterId: id(20), values: {
  'builtin:title': 'Matter title', 'custom:headline': 'Projected title', 'builtin:stage': 'draft',
  'related:plannedChannels': ['Bilibili', 'YouTube'],
  'related:cover': { id: 'cover', kind: 'image', name: 'Night cover', url: 'https://example.test/cover.png' },
  'related:scriptOutline': '00:00 opening shot',
  'related:publications': [
    { id: 'bilibili', channel: 'Bilibili', assetVersion: 'Wide V4', status: 'scheduled', scheduledAt: 1_780_000_000_000 },
    { id: 'xiaohongshu', channel: '小红书', assetVersion: 'Vertical V2', status: 'review' },
    { id: 'youtube', channel: 'YouTube', assetVersion: 'Wide V5', status: 'published' }
  ]
} })
const stages = space.stages
const onSelect = () => {}
const onDetails = () => {}
function layout(kind: WorkbenchLayoutKind, rows: Row[] = [topic]) {
  return render(WorkbenchLayout, { config: { ...config, layout: workbenchViewLayout(kind) }, rows, space, stages, onSelect, onDetails, runs: new Map() })
}

it.each(['table', 'board', 'gallery', 'groupedList', 'calendar'] as const)('renders the same projected matter in %s', kind => {
  const html = layout(kind)
  expect(html).toContain(`data-layout="${kind}"`)
  expect(html.match(/data-row-id=/g)).toHaveLength(1)
  expect(html).toContain('Projected title')
  expect(html).not.toContain('Matter title')
  expect(html).toContain('YouTube')
  expect(html).toContain('Draft')
})

it('uses the chosen cover ratio and renders the declared image binding and missing-media placeholder', () => {
  const html = render(WorkbenchLayout, {
    config: { ...config, layout: { kind: 'gallery', density: 'compact', coverRatio: '4:3' } },
    rows: [topic, { id: id(21), matterId: id(21), values: { 'builtin:title': 'Missing cover' } }], space, stages, onSelect, onDetails, runs: new Map()
  })
  expect(html).toContain('data-ratio="4:3"')
  expect(html).toContain('data-density="compact"')
  expect(html).toContain('alt="Night cover"')
  expect(html).toContain('No cover')
})

it('shows separate channel rows for one matter and keeps undated rows visible', () => {
  const rows = [
    ['Bilibili', 1_780_000_000_000], ['小红书', 1_780_001_000_000], ['YouTube', null]
  ].map(([channel, date], index) => WorkbenchViewRow.parse({ ...topic, id: `event-${index}`, publicationId: `publication-${index}`, values: {
    ...topic.values, 'builtin:publicationChannel': channel, 'builtin:scheduledAt': date
  } }))
  const html = layout('calendar', rows)
  expect(html.match(/data-row-id=/g)).toHaveLength(3)
  expect(html).toContain('<h2>Bilibili</h2>')
  expect(html).toContain('<h2>小红书</h2>')
  expect(html).toContain('<h2>Unscheduled</h2>')
})

it('renders only declared inspector projections, including all publication plans', () => {
  const html = render(InspectorSlots, { row: topic, slots: config.slots.preview, space })
  expect(html).toContain('00:00 opening shot')
  expect(html).toContain('No media preview')
  expect(html.match(/data-publication-id=/g)).toHaveLength(3)
  expect(html).toContain('Vertical V2')
  expect(html).not.toContain('Night cover')
})
