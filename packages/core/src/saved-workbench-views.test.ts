import { expect, it } from 'vitest'
import { retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

const config = { query: { dataset: 'matters' }, layout: { kind: 'board' }, slots: {} } as const

it('savedViews.list', async () => {
  expect(await core.call('savedViews.list', scope, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('savedViews.save', async () => {
  expect(await core.call('savedViews.save', { ...scope, ...config, id: 'editorial', name: 'Editorial', expectedRevision: 1 }, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('savedViews.delete', async () => {
  expect(await core.call('savedViews.delete', { ...scope, id: 'editorial', expectedRevision: 1 }, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('savedViews.preview', async () => {
  expect(await core.call('savedViews.preview', { ...scope, ...config }, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('launchRecipes.list', async () => {
  expect(await core.call('launchRecipes.list', scope, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('launchRecipes.save', async () => {
  expect(await core.call('launchRecipes.save', { ...scope, id: 'report', name: 'Report', preferredLayout: 'room', expectedRevision: 0 }, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})

it('launchRecipes.delete', async () => {
  expect(await core.call('launchRecipes.delete', { ...scope, id: 'report', expectedRevision: 3 }, 'saved_workbench_views', 'launch_recipes')).toEqual(retiredError('saved-views-retired'))
})
