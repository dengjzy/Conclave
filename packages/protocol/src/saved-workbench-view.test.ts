import { expect, it } from 'vitest'
import { Matter } from './matter'
import { MatterMedia, Publication } from './matter-media'
import { CORE_FEATURES, rpcNotificationSchemas, rpcSchemas } from './rpc'
import { savedWorkbenchViewPresets } from './saved-workbench-presets'
import { LaunchRecipe, SavedWorkbenchView, WorkbenchViewField, workbenchFieldKey } from './saved-workbench-view'
import { defaultMatterKind } from './workbench-presets'

const matterId = 'a9c642e1-3c91-457d-b402-b52f3d41b6fd'
const recipe = { id: 'edit-standard', spaceId: 'studio', revision: 1, name: 'Editing', preferredLayout: 'room' }
const view = {
  schemaVersion: 1, id: 'edit-desk', spaceId: 'studio', revision: 3, name: 'Editing desk', createdAt: 1, updatedAt: 2,
  query: {
    dataset: 'matters',
    filters: [{ field: { builtin: 'stage' }, op: 'in', value: ['draft', 'review'] }],
    sort: [{ field: { builtin: 'updatedAt' }, direction: 'desc' }]
  },
  layout: { kind: 'gallery', density: 'comfortable', coverRatio: '16:9' },
  slots: {
    title: { render: 'text', field: { builtin: 'title' } },
    cover: { render: 'thumbnail', field: { related: 'cover' } },
    meta: [{ render: 'tags', field: { custom: 'channelTags' } }],
    preview: [{ render: 'videoPreview', field: { related: 'selectedCut' } }]
  },
  launchRecipeId: 'edit-standard'
}

it('round-trips a versioned view with typed built-in, custom and related fields', () => {
  const saved = SavedWorkbenchView.parse(view)
  expect(saved).toEqual(view)
  expect(workbenchFieldKey(saved.slots.title.field)).toBe('builtin:title')
  expect(workbenchFieldKey({ custom: 'channelTags' })).toBe('custom:channelTags')
  expect(workbenchFieldKey({ related: 'selectedCut' })).toBe('related:selectedCut')
  expect(WorkbenchViewField.safeParse({ builtin: 'title', custom: 'channelTags' }).success).toBe(false)
  expect(WorkbenchViewField.safeParse({ related: 'unknownRelation' }).success).toBe(false)
  expect(SavedWorkbenchView.safeParse({ ...saved, schemaVersion: 2 }).success).toBe(false)
  expect(SavedWorkbenchView.safeParse({ ...saved, layout: { ...saved.layout, coverRatio: '2:1' } }).success).toBe(false)
})

it('puts the same config on preview and revision-checked saves', () => {
  const { id, name, schemaVersion, spaceId, query, layout, slots, launchRecipeId } = SavedWorkbenchView.parse(view)
  const preview = { spaceId, query, layout, slots, launchRecipeId }
  const save = rpcSchemas['savedViews.save'].params
  expect(save.parse({ ...preview, name, expectedRevision: 0 })).toMatchObject({ name, expectedRevision: 0 })
  expect(save.parse({ ...preview, id, name, schemaVersion, expectedRevision: 3 })).toMatchObject({ id, expectedRevision: 3 })
  expect(save.safeParse({ ...preview, id, name }).success).toBe(false)
  expect(rpcSchemas['savedViews.preview'].params.parse(preview)).toEqual(preview)
  expect(rpcSchemas['savedViews.delete'].params.safeParse({ spaceId, id, expectedRevision: 0 }).success).toBe(false)
  expect(rpcNotificationSchemas['savedViews.changed'].parse({ spaceId })).toEqual({ spaceId })
  expect(CORE_FEATURES).not.toContain('workbench-saved-views')
})

it('keeps recipes declarative and validates the agent and layout suggestions', () => {
  expect(LaunchRecipe.parse(recipe).toolkitBundleIds).toEqual([])
  const input = {
    spaceId: recipe.spaceId, name: recipe.name, preferredLayout: 'tiled', expectedRevision: 0,
    defaultAgent: 'pi', recommendedNodeId: 'gpu-node', toolkitBundleIds: ['editing']
  }
  expect(rpcSchemas['launchRecipes.save'].params.parse(input)).toEqual(input)
  expect(LaunchRecipe.safeParse({ ...recipe, defaultAgent: 'unknown-agent' }).success).toBe(false)
  expect(LaunchRecipe.safeParse({ ...recipe, preferredLayout: 'calendar' }).success).toBe(false)
  expect(rpcSchemas['launchRecipes.delete'].params.safeParse({ id: recipe.id, expectedRevision: 1 }).success).toBe(false)
})

it('reads old matters and leaves absent media fields unset on writes from old clients', () => {
  const old = { id: matterId, spaceId: 'studio', title: 'Night footage', stage: 'draft', createdAt: 1, updatedAt: 2 }
  expect(Matter.parse(old)).toMatchObject({ tags: [], media: [], publications: [] })
  const save = rpcSchemas['matters.save'].params
  expect(save.parse(old)).not.toHaveProperty('media')
  expect(save.parse(old)).not.toHaveProperty('publications')
  expect(save.parse(old)).not.toHaveProperty('tags')
  expect(save.parse({ ...old, tags: [], media: [], publications: [] })).toMatchObject({ tags: [], media: [], publications: [] })
})

it('retains distinct per-channel plans and safe media references', () => {
  const image = MatterMedia.parse({ id: 'cover', kind: 'image', role: 'cover', attachmentId: `${'a'.repeat(64)}.png` })
  const cut = MatterMedia.parse({ id: 'cut', kind: 'video', url: 'https://media.example/night.webm' })
  const first = Publication.parse({ id: 'one', channel: 'B 站', status: 'scheduled', scheduledAt: 1_794_000_000_000, assetVersion: 'v4' })
  const second = Publication.parse({ id: 'two', channel: 'YouTube', status: 'draft', account: 'Studio' })
  const params = { id: matterId, spaceId: 'studio', title: 'Night footage', stage: 'draft', media: [image, cut], publications: [first, second] }
  expect(rpcSchemas['matters.save'].params.parse(params)).toMatchObject(params)
  const rows = [first, second].map((publication) => ({
    id: `${matterId}:${publication.id}`, matterId, publicationId: publication.id,
    values: { 'related:publications': [first, second], 'related:cover': image, 'builtin:publicationChannel': publication.channel }
  }))
  expect(rpcSchemas['savedViews.preview'].result.parse({ rows, count: rows.length })).toEqual({ rows, count: 2 })
  expect(rpcSchemas['matters.save'].params.safeParse({ ...params, publications: [first, first] }).success).toBe(false)
  expect(MatterMedia.safeParse({ id: 'image', kind: 'image', url: 'file:///tmp/private.png' }).success).toBe(false)
  expect(MatterMedia.safeParse({ id: 'image', kind: 'image' }).success).toBe(false)
  expect(Publication.safeParse({ ...first, externalUrl: 'javascript:alert(1)' }).success).toBe(false)
  expect(Publication.safeParse({ ...first, status: 'complete' }).success).toBe(false)
})

it('provides editable variations through the same schema for every template', () => {
  expect(savedWorkbenchViewPresets('general').map(({ layout }) => layout.kind)).toEqual(['table', 'board'])
  expect(savedWorkbenchViewPresets('engineering').map(({ nameEn }) => nameEn)).toEqual(['All matters', 'Board', 'Table'])
  expect(savedWorkbenchViewPresets('content-studio').map(({ layout }) => layout.kind)).toEqual(['gallery', 'board', 'calendar'])
  expect(savedWorkbenchViewPresets('content-studio').map(({ query }) => query.dataset)).toEqual(['matters', 'matters', 'deliveries'])
  expect(savedWorkbenchViewPresets('constructor')).toEqual(savedWorkbenchViewPresets('general'))
  expect(defaultMatterKind('content-studio')).toBe('topic')
  expect(defaultMatterKind('engineering')).toBe('item')
  expect(defaultMatterKind()).toBe('item')
  for (const template of ['general', 'engineering', 'content-studio']) {
    for (const preset of savedWorkbenchViewPresets(template)) {
      const parsed = rpcSchemas['savedViews.save'].params.parse({ ...preset, spaceId: template, expectedRevision: 0 })
      expect(parsed).toMatchObject(preset)
    }
  }
})
