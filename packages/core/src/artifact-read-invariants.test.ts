import { expect, it } from 'vitest'
import { legacyId, ref, retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('artifacts.get', async () => {
  expect(await core.call('artifacts.get', ref, 'artifacts')).toEqual(retiredError('workflow-runs-retired'))
})

it('rejects historical artifact lookup even at full run and step scope', async () => {
  expect(await core.call('artifacts.list', { ...scope, matterId: legacyId, runId: legacyId, stepRunId: legacyId }, 'artifacts')).toEqual(retiredError('workflow-runs-retired'))
})

it('rejects workspace-tab artifact lookup', async () => {
  expect(await core.call('artifacts.list', { ...scope, tabId: 'conversation:old' }, 'artifacts')).toEqual(retiredError('workflow-runs-retired'))
})
