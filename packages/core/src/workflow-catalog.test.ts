import { expect, it } from 'vitest'
import { retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('workspace.activity', async () => {
  expect(await core.call('workspace.activity', scope)).toEqual(retiredError('workspace-activity-retired'))
})

it('does not synthesize retired activity counts', async () => {
  expect(await core.call('workspace.activity', { ...scope, countsOnly: true })).toEqual(retiredError('workspace-activity-retired'))
})

it('workspace.delivery', async () => {
  expect(await core.call('workspace.delivery', scope)).toEqual(retiredError('workspace-activity-retired'))
})
