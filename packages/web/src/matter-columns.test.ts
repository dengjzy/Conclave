import { space, matter, id } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { visibleMatters, matterStages } from './matter-board'

it("keeps configured stages when empty", () => {
  const columns = matterStages(space, [])
  expect(columns).toEqual(space.stages)
  expect(columns).not.toBe(space.stages)
  expect(visibleMatters([], space.id)).toEqual([])
})

it("uses a visible incoming stage exactly once", () => {
  const item = { ...matter, stage: 'legacy' }
  const columns = matterStages(space, [item, item])
  expect(columns).toHaveLength(3)
  expect(columns[2]).toEqual({ key: 'legacy', title: 'legacy' })
  expect(space.stages).toHaveLength(2)
})

it("does not create an extra column for archived imports", () => {
  const archived = { ...matter, stage: 'retired', archivedAt: 5 }
  expect(matterStages(space, [archived])).toEqual(space.stages)
  expect(visibleMatters([archived, matter], space.id)).toEqual([matter])
})

it("always has an open column for a blank space", () => {
  const columns = matterStages({ stages: [] }, [])
  expect(columns).toHaveLength(1)
  expect(columns[0]?.key).toBe('open')
  expect(columns[0]?.title).toBe('Open')
})

it("preserves stage-specific filtering in each workbench", () => {
  const rows = [matter, { ...matter, spaceId: 'other', id: id(22) }]
  expect(visibleMatters(rows, space.id, 'draft')).toEqual([matter])
  expect(visibleMatters(rows, space.id, 'review')).toEqual([])
  expect(visibleMatters(rows, 'other')).toEqual([rows[1]])
})
