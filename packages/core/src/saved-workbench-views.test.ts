import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import {
  LaunchRecipeInput, MatterInput, ResourceInput, SavedWorkbenchViewInput, WorkbenchSpaceV2, WorkbenchViewConfig,
  WorkflowSpaceInput, workbenchViewLayout, WorkbenchViewRow
} from '@conclave/protocol'
import { CoreDatabase, migrateCoreDatabase } from './core-database'
import { NodeMesh } from './node-mesh'
import { Rejection } from './rejection'
import { SavedWorkbenchViews } from './saved-workbench-views'
import { WorkflowCatalog } from './workflow-catalog'

const mediaSpace = WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', templateId: 'content-studio',
  fields: [{ key: 'season', label: 'Season', type: 'tags' }] })
const engineeringSpace = WorkflowSpaceInput.parse({ id: 'engineering', name: 'Engineering', templateId: 'engineering' })
const config = WorkbenchViewConfig.parse({ query: { dataset: 'matters' }, layout: { kind: 'table' }, slots: {} })
const legacyId = '1ad0c264-cc89-487b-806a-7dd5398302c6'
const channels = [
  { id: 'bili', channel: 'Bilibili', status: 'scheduled' as const, scheduledAt: 1700, assetVersion: 'Landscape v4' },
  { id: 'red', channel: 'Xiaohongshu', status: 'review' as const, assetVersion: 'Portrait v2' },
  { id: 'yt', channel: 'YouTube', status: 'scheduled' as const, scheduledAt: 2100, titleOverride: 'Night video' }
]

function fixture(work: (catalog: WorkflowCatalog, views: SavedWorkbenchViews, notifications: string[]) => void) {
  const db = new DatabaseSync(':memory:')
  try {
    const catalog = new WorkflowCatalog(new CoreDatabase(db).database())
    new NodeMesh(db, tmpdir())
    const notifications: string[] = []
    catalog.saveSpace(mediaSpace)
    catalog.saveSpace(engineeringSpace)
    work(catalog, new SavedWorkbenchViews(catalog, space => notifications.push(space)), notifications)
  } finally {
    db.close()
  }
}

function reason(value: string, message?: string) {
  return expect.objectContaining({ name: new Rejection(value).name, reason: value, ...(message && { message: expect.stringContaining(message) }) })
}

describe('saved workbench storage and query', () => {
  it('upgrades v75 in place and keeps edits, removed presets and older matter fields across restart', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'conclave-saved-views-'))
    const file = path.join(root, 'conclave.db')
    const raw = new DatabaseSync(file)
    const oldTopic = { id: legacyId, spaceId: 'studio', title: 'Night scenes', stage: 'draft', createdAt: 40, updatedAt: 41 }
    try {
      migrateCoreDatabase(raw, 75)
      const space = WorkbenchSpaceV2.parse({ ...mediaSpace, createdAt: 10, updatedAt: 20 })
      raw.prepare('INSERT INTO workbench_spaces_v2(id,position,data_json,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(space.id, 1, JSON.stringify(space), 10, 20)
      raw.prepare(`INSERT INTO matters(id,space_id,title,stage,data_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
        .run(legacyId, space.id, oldTopic.title, oldTopic.stage, JSON.stringify(oldTopic), 40, 41)
      const v75Tables = raw.prepare('SELECT name FROM sqlite_schema WHERE type=? ORDER BY name').all('table')
      expect(raw.prepare('PRAGMA user_version').get()?.user_version).toBe(75)
      migrateCoreDatabase(raw)
      expect(raw.prepare('PRAGMA user_version').get()?.user_version).toBe(77)
      expect(raw.prepare('SELECT name FROM sqlite_schema WHERE type=? ORDER BY name').all('table')).toEqual(expect.arrayContaining(v75Tables))
      expect(raw.prepare('SELECT data_json FROM matters WHERE id=?').get(legacyId)?.data_json).toBe(JSON.stringify(oldTopic))

      const catalog = new WorkflowCatalog(raw)
      const views = new SavedWorkbenchViews(catalog)
      expect(catalog.matter(legacyId)).toMatchObject({ ...oldTopic, media: [], tags: [], publications: [] })
      expect(views.list('studio').map(view => view.layout.kind)).toEqual(['gallery', 'board', 'calendar'])
      expect(catalog.saveMatter(MatterInput.parse({ ...oldTopic, publications: channels })).publications).toEqual(channels)
      expect(catalog.saveMatter(MatterInput.parse({ ...oldTopic, title: 'Renamed by an older client' })).publications).toEqual(channels)
      const recipe = views.saveRecipe(LaunchRecipeInput.parse({
        spaceId: 'studio', expectedRevision: 0, name: 'Edit', preferredLayout: 'room', toolkitBundleIds: ['script-tools']
      }))
      for (const view of views.list('studio')) views.delete({ spaceId: view.spaceId, id: view.id, expectedRevision: view.revision })
      const saved = views.save(SavedWorkbenchViewInput.parse({
        ...config, spaceId: 'studio', expectedRevision: 0, name: 'Editorial', launchRecipeId: recipe.id
      }))
      raw.close()

      const store = new CoreDatabase(file)
      try {
        const reopened = new WorkflowCatalog(store.database())
        const restored = new SavedWorkbenchViews(reopened)
        expect(restored.list('studio')).toEqual([{ ...saved, count: 1 }])
        expect(restored.recipes('studio')).toEqual([recipe])
        expect(reopened.matter(legacyId)).toMatchObject({ title: 'Renamed by an older client', publications: channels })
        expect(store.database().prepare('PRAGMA foreign_key_check').all()).toEqual([])
      } finally {
        store.close()
      }
    } finally {
      if (raw.isOpen) raw.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('combines scoped filter fields and sorts deterministically across projections', () => fixture((catalog, views) => {
    const resource = catalog.saveResource(ResourceInput.parse({ kind: 'directory', label: 'Footage', spaceId: 'studio',
      uriOrPath: '/media/night', defaultAccess: 'read_only' }))
    const make = (title: string, stage: string, spaceId = 'studio') => catalog.saveMatter(MatterInput.parse({
      title, stage, spaceId, tags: ['noise'], customFields: { season: 'pilot，outdoors' },
      resourceIds: spaceId === 'studio' ? [resource.id] : [], externalRef: {
        connectorId: 'local/issues', externalKey: 'NIGHT-21', url: 'https://example.com/issue/21', snapshotMarkdown: 'Snapshot', fetchedAt: 1
      }
    }))
    const second = make('Night 10', 'draft')
    const first = make('Night 2', 'draft')
    make('Another night', 'pitch')
    make('Private night', 'draft', 'engineering')
    const query = WorkbenchViewConfig.parse({ ...config, query: {
      dataset: 'sources', keyword: 'night-21', filters: [
        { field: { builtin: 'stage' }, op: 'in', value: ['draft', 'review'] },
        { field: { builtin: 'tags' }, op: 'eq', value: 'noise' },
        { field: { custom: 'season' }, op: 'contains', value: 'outdoor' },
        { field: { builtin: 'paths' }, op: 'contains', value: '/media/night' },
        { field: { builtin: 'sourceBinding' }, op: 'eq', value: 'local/issues' }
      ],
      sort: [{ field: { builtin: 'title' }, direction: 'asc' }]
    } })
    const result = views.preview('studio', query)
    expect(result.count).toBe(2)
    expect(result.rows.map(row => row.matterId)).toEqual([first.id, second.id])
    expect(WorkbenchViewRow.parse(result.rows[0]).values).toMatchObject({
      'builtin:snapshot': 'Snapshot', 'builtin:paths': ['/media/night'], 'custom:season': ['pilot', 'outdoors']
    })
    catalog.saveSpace({ ...mediaSpace, sourceBindings: ['some-other-instance'] })
    expect(views.preview('studio', query)).toEqual({ rows: [], count: 0 })
  }))

  it('keeps a single topic card and projects distinct channel rows in calendar and deliveries', () => fixture((catalog, views) => {
    const matter = catalog.saveMatter(MatterInput.parse({
      spaceId: 'studio', title: 'Night scenes', stage: 'draft', publications: channels, media: [
        { id: 'cover', kind: 'image', role: 'cover', url: 'https://example.com/poster.png' },
        { id: 'preview', kind: 'video', role: 'preview', url: 'https://example.com/preview.mp4' }
      ]
    }))
    for (const layout of ['gallery', 'board', 'table', 'groupedList'] as const) {
      const preview = views.preview('studio', { ...config, layout: workbenchViewLayout(layout) })
      expect(preview.count).toBe(1)
      expect(WorkbenchViewRow.parse(preview.rows[0])).toMatchObject({ matterId: matter.id, values: {
        'related:cover': { url: 'https://example.com/poster.png' }, 'related:plannedChannels': ['Bilibili', 'Xiaohongshu', 'YouTube']
      } })
    }
    const schedule = views.list('studio').find(view => view.layout.kind === 'calendar')
    if (!schedule) throw new Error('Missing calendar preset')
    expect(schedule.count).toBe(3)
    const calendar = views.preview('studio', schedule)
    expect(calendar.rows.map(row => row.matterId)).toEqual([matter.id, matter.id, matter.id])
    expect(calendar.rows.map(row => row.publicationId)).toEqual(['bili', 'yt', 'red'])
    expect(calendar.rows[1]?.values['builtin:title']).toBe('Night video')
    expect(calendar.rows[2]?.values['builtin:scheduledAt']).toBeNull()
    expect(views.preview('studio', { ...schedule, layout: workbenchViewLayout('table') }).rows).toEqual(calendar.rows)
    expect(views.preview('engineering', schedule).rows).toEqual([])
  }))

  it('advances the matter timestamp for same-millisecond edits and rejects stale publication changes', () => fixture(catalog => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const matter = catalog.saveMatter(MatterInput.parse({ spaceId: 'studio', title: 'Night scenes', stage: 'draft', publications: channels }))
      const concurrent = catalog.saveMatter({ ...matter, title: 'Night shoot', expectedUpdatedAt: matter.updatedAt })
      expect(concurrent.updatedAt).toBe(matter.updatedAt + 1)
      expect(() => catalog.saveMatter({ ...matter, publications: [], expectedUpdatedAt: matter.updatedAt }))
        .toThrow(reason('matter-revision-conflict'))
      expect(catalog.matter(matter.id)).toEqual(concurrent)
      const restored = catalog.saveMatter({ ...concurrent, publications: channels.slice(0, 2), expectedUpdatedAt: concurrent.updatedAt })
      expect(restored).toMatchObject({ title: 'Night shoot', updatedAt: concurrent.updatedAt + 1, publications: channels.slice(0, 2) })
    } finally {
      clock.mockRestore()
    }
  }))

  it('validates scoped references and protects competing changes with expectedRevision', () => fixture((catalog, views, notifications) => {
    const recipe = views.saveRecipe(LaunchRecipeInput.parse({ spaceId: 'studio', name: 'Review', expectedRevision: 0, preferredLayout: 'room', recommendedNodeId: 'local' }))
    const create = SavedWorkbenchViewInput.parse({ spaceId: 'studio', expectedRevision: 0, name: 'Review queue', ...config })
    const saved = views.save({ ...create, launchRecipeId: recipe.id })
    const edit = { ...saved, expectedRevision: saved.revision, name: 'Evening reviews' }
    expect(views.save(edit)).toMatchObject({ revision: 2, name: 'Evening reviews' })
    expect(() => views.save(edit)).toThrow(reason('saved-view-revision-conflict', 'revision 2'))
    expect(() => views.delete({ ...edit })).toThrow(reason('saved-view-revision-conflict'))
    expect(() => views.save({ ...create, spaceId: 'engineering', launchRecipeId: recipe.id })).toThrow(reason('launch-recipe-not-found'))
    expect(() => views.preview('engineering', { ...config, slots: { ...config.slots, title: { field: { custom: 'season' }, render: 'tags' } } }))
      .toThrow(reason('saved-view-invalid-field', 'custom:season'))
    expect(() => views.preview('studio', { ...config, layout: { kind: 'calendar', density: 'compact', dateField: { builtin: 'stage' } } }))
      .toThrow(reason('saved-view-invalid-layout'))
    expect(() => views.preview('studio', { ...config, slots: { ...config.slots, cover: { field: { related: 'cover' }, render: 'videoPreview' } } }))
      .toThrow(reason('saved-view-invalid-slot'))
    expect(() => views.preview('studio', { ...config, slots: { ...config.slots, meta: [{ field: { builtin: 'assetVersion' }, render: 'text' }] } }))
      .toThrow(reason('saved-view-invalid-field', 'deliveries dataset or a calendar layout'))
    expect(() => views.deleteRecipe({ ...recipe, expectedRevision: 1 })).toThrow(reason('launch-recipe-in-use'))
    expect(views.saveRecipe({ ...recipe, expectedRevision: 1, preferredLayout: 'tiled' })).toMatchObject({ revision: 2 })
    expect(() => views.saveRecipe({ ...recipe, expectedRevision: 1 })).toThrow(reason('saved-view-revision-conflict'))
    views.delete({ ...saved, expectedRevision: 2 })
    expect(() => views.save({ ...create, id: saved.id })).toThrow(reason('saved-view-invalid-identity'))
    expect(() => views.save(edit)).toThrow(reason('saved-view-revision-conflict', 'deleted'))
    expect(notifications).toEqual(['studio', 'studio', 'studio', 'studio', 'studio'])
    catalog.remove('workbench_spaces_v2', 'studio')
    expect(catalog.db.prepare('SELECT id FROM launch_recipes WHERE space_id=?').all('studio')).toEqual([])
    expect(catalog.db.prepare('SELECT id FROM saved_workbench_views WHERE space_id=?').all('studio')).toEqual([])
    expect(views.list('engineering').map(view => view.layout.kind)).toEqual(['table', 'board', 'table'])
  }))
})
