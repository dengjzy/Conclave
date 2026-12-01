import { beginRender, control, controls, dispatch } from '../test/workbench-events'
import { render, seedSpace, resource, matter, space, trigger, workflow, wire } from '../test/workbench-fixture'
import { WorkflowSettings } from './components/WorkflowSettings'
import { expect, it } from 'vitest'
import { TriggerInput, type TriggerRule } from '@conclave/protocol'

it('rejects placeholder resource IDs in imported watcher presets', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'watcher', resourceId: '{resource}' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.resourceId')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'manual' } })
  expect(corrected).toMatchObject({ source: { kind: 'manual' } })
})

it('checks hourly intervals before accepting a preset', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'schedule', schedule: { kind: 'hourly', every: -1 } } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.schedule.every')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'schedule', schedule: { kind: 'hourly', every: 4 } } })
  expect(corrected).toMatchObject({ source: { kind: 'schedule', schedule: { kind: 'hourly', every: 4 } } })
})

const sources: TriggerRule['source'][] = [
  { kind: 'manual' }, { kind: 'watcher', resourceId: resource.id },
  { kind: 'schedule', schedule: { kind: 'daily', time: '23:15' } },
  { kind: 'schedule', schedule: { kind: 'weekdays', time: '09:00' } },
  { kind: 'schedule', schedule: { kind: 'weekly', time: '10:30', days: [1, 5] } },
  { kind: 'schedule', schedule: { kind: 'hourly', every: 4 } }
]

it.each(sources)('configures the selected trigger source and sends its complete v19 payload ($kind)', async source => {
  seedSpace()
  const client = wire()
  beginRender()
  render(WorkflowSettings, {})
  dispatch(control('button', 'data-testid', 'trigger-new'), 'onClick')
  beginRender()
  render(WorkflowSettings, {})
  dispatch(control('select', 'name', 'source'), 'onChange', { target: { value: source.kind } })
  beginRender()
  const html = render(WorkflowSettings, {})
  expect(control('select', 'name', 'source').value).toBe(source.kind)
  expect(html.includes('name="schedule"')).toBe(source.kind === 'schedule')
  expect(html.includes('name="resource"')).toBe(source.kind === 'watcher')
  expect(control('input', 'name', 'enabled').defaultChecked).toBe(true)
  const form = new FormData()
  for (const [key, value] of Object.entries({ source: source.kind, workflow: workflow.id, name: '  Publish  ', matter: matter.id })) form.set(key, value)
  if (source.kind === 'watcher') form.set('resource', source.resourceId)
  if (source.kind === 'schedule') form.set('schedule', JSON.stringify(source.schedule))
  const save = controls().find(el => el.props.kind === 'trigger')?.props.save
  if (typeof save !== 'function') throw new Error('Expected trigger form save')
  const saved = save(client.rpc, form, trigger.id)
  expect(client.sent[0]?.method).toBe('triggers.save')
  expect(client.sent[0]?.params).toMatchObject({ spaceId: space.id, workflowId: workflow.id, matterId: matter.id, enabled: false, name: 'Publish', source })
  client.respond('triggers.save', { ...trigger, ...client.sent[0]?.params })
  expect(await saved).toMatchObject({ id: trigger.id, source })
})
