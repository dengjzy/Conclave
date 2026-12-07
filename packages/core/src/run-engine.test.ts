import { expect, it } from 'vitest'
import { legacyId, legacyRun, ref, retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('runs.start', async () => {
  expect(await core.call('runs.start', legacyRun, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.get', async () => {
  expect(await core.call('runs.get', ref, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.list', async () => {
  expect(await core.call('runs.list', { ...scope, matterId: legacyId }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.steps', async () => {
  expect(await core.call('runs.steps', { runId: legacyId }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.worktrees', async () => {
  expect(await core.call('runs.worktrees', { runId: legacyId }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.approve', async () => {
  expect(await core.call('runs.approve', { stepRunId: legacyId }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.retry', async () => {
  expect(await core.call('runs.retry', { stepRunId: legacyId }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.verifyStep', async () => {
  expect(await core.call('runs.verifyStep', { stepRunId: legacyId, note: 'Manual verification', outcome: 'succeeded' }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.setHumanPending', async () => {
  expect(await core.call('runs.setHumanPending', { stepRunId: legacyId, pending: true }, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('runs.cancel', async () => {
  expect(await core.call('runs.cancel', ref, 'work_runs', 'step_runs')).toEqual(retiredError('workflow-runs-retired'))
})
