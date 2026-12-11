import { RPC_ERROR } from '@conclave/protocol'
import { expect, it } from 'vitest'
import { ref, retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('triggers.list', async () => {
  expect(await core.call('triggers.list', scope, 'triggers', 'work_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('triggers.fire', async () => {
  expect(await core.call('triggers.fire', { ...ref, eventId: 'event-1' }, 'triggers', 'work_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it('rejects a previously received event id', async () => {
  expect(await core.call('triggers.fire', { ...ref, eventId: 'event-1' }, 'triggers', 'work_runs')).toEqual(retiredError('workflow-runs-retired'))
})

it.each(['workflow-runs-v2', 'workflow-completion-stage', 'workbench-stage-semantics'])(
  'no longer advertises %s', async feature => {
    expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain(feature)
  }
)

it('does not install a manual trigger', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Historical trigger', workflowId: 'report', source: { kind: 'manual' } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a manual calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'schedule', schedule: { kind: 'manual' } } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a daily calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'schedule', schedule: { kind: 'daily', time: '14:30' } } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a weekdays calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'schedule', schedule: { kind: 'weekdays', time: '09:00' } } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a hourly calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'schedule', schedule: { kind: 'hourly', every: 4 } } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a weekly calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'schedule', schedule: { kind: 'weekly', time: '10:00', days: [1, 5] } } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not install a folder watcher calendar or watcher source', async () => {
  expect(await core.call('triggers.save', { ...scope, name: 'Legacy trigger', workflowId: 'report', source: { kind: 'watcher', resourceId: ref.id } }, 'triggers')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not advertise workbench-saved-views', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('workbench-saved-views')
})

it('does not advertise workspace-panes', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('workspace-panes')
})

it('does not advertise workspace-toolkits', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('workspace-toolkits')
})

it('does not advertise delivery-ledger', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('delivery-ledger')
})

it('does not advertise assembly-hub', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('assembly-hub')
})

it('does not advertise workspace-activity', async () => {
  expect((await core.live('system.hello', { protocolVersion: 19 })).features ?? []).not.toContain('workspace-activity')
})

it('returns method-not-found to a v18 caller for retired recurring routines', async () => {
  const before = core.db.prepare('SELECT * FROM _legacy_routines').all()
  for (const method of ['routines.list', 'routines.create', 'routines.runNow']) {
    const frame = await core.raw(method, {})
    expect(frame).toMatchObject({ error: { code: RPC_ERROR.methodNotFound } })
  }
  expect(core.db.prepare('SELECT * FROM _legacy_routines').all()).toEqual(before)
  expect(core.db.prepare('SELECT count(*) AS n FROM scheduled_runs').get()?.n).toBe(0)
})
