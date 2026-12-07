import { expect, it } from 'vitest'
import { legacyMatter, legacyWorkflow, ref, retiredError, retiredWireFixture, scope, scopedRef } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('matters.list', async () => {
  expect(await core.call('matters.list', scope, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('matters.get', async () => {
  expect(await core.call('matters.get', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('matters.save', async () => {
  expect(await core.call('matters.save', legacyMatter, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('rejects v19 optimistic matter edits', async () => {
  expect(await core.call('matters.save', { ...legacyMatter, expectedUpdatedAt: 10, body: 'Changed' }, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('matters.delete', async () => {
  expect(await core.call('matters.delete', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('resources.list', async () => {
  expect(await core.call('resources.list', scope, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('resources.get', async () => {
  expect(await core.call('resources.get', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('resources.save', async () => {
  expect(await core.call('resources.save', { ...scopedRef, kind: 'directory', label: 'Folder', uriOrPath: '/workspace', defaultAccess: 'in_place' }, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not provision a workflow worktree', async () => {
  expect(await core.call('resources.save', { ...scopedRef, kind: 'git_repo', label: 'Repo', uriOrPath: '/repo', defaultAccess: 'worktree' }, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('resources.delete', async () => {
  expect(await core.call('resources.delete', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('workflows.list', async () => {
  expect(await core.call('workflows.list', scope, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('workflows.get', async () => {
  expect(await core.call('workflows.get', { id: legacyWorkflow.id }, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('workflows.save', async () => {
  expect(await core.call('workflows.save', legacyWorkflow, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('workflows.delete', async () => {
  expect(await core.call('workflows.delete', { id: legacyWorkflow.id }, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('triggers.get', async () => {
  expect(await core.call('triggers.get', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('triggers.delete', async () => {
  expect(await core.call('triggers.delete', ref, 'matters', 'resources', 'workflows', 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})
