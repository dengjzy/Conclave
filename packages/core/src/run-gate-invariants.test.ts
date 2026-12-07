import { expect, it } from 'vitest'
import { legacyId, legacyRun, retiredError, retiredWireFixture } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('does not mutate a historical Gate on failed verification', async () => {
  expect(await core.call('runs.verifyStep', { stepRunId: legacyId, note: 'Failed check', outcome: 'failed' }, 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not clear a historical human-pending marker', async () => {
  expect(await core.call('runs.setHumanPending', { stepRunId: legacyId, pending: false }, 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not start a run even with an explicit target node', async () => {
  expect(await core.call('runs.start', { ...legacyRun, targetNodeId: 'local' }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})
