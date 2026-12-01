import { id, matter, resource, trigger } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { TriggerInput } from '@conclave/protocol'

it('requires a stable trigger UUID', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, id: 'manual' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('id')
  const corrected = TriggerInput.parse({ ...original, id: id(20) })
  expect(corrected).toMatchObject({ id: id(20) })
})

it('requires a valid space key', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, spaceId: 'Release Lab' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('spaceId')
  const corrected = TriggerInput.parse({ ...original, spaceId: 'release-lab' })
  expect(corrected).toMatchObject({ spaceId: 'release-lab' })
})

it('requires a named trigger', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, name: '' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('name')
  const corrected = TriggerInput.parse({ ...original, name: 'Run nightly' })
  expect(corrected).toMatchObject({ name: 'Run nightly' })
})

it('requires a valid target workflow', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, workflowId: 'bad name' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('workflowId')
  const corrected = TriggerInput.parse({ ...original, workflowId: 'nightly' })
  expect(corrected).toMatchObject({ workflowId: 'nightly' })
})

it('requires a stable matter binding', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, matterId: 'ticket' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('matterId')
  const corrected = TriggerInput.parse({ ...original, matterId: matter.id })
  expect(corrected).toMatchObject({ matterId: matter.id })
})

it('validates watched resource identifiers', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'watcher', resourceId: 'db' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.resourceId')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'watcher', resourceId: resource.id } })
  expect(corrected).toMatchObject({ source: { kind: 'watcher', resourceId: resource.id } })
})

it('requires a supported trigger source', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'file' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.kind')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'manual' } })
  expect(corrected).toMatchObject({ source: { kind: 'manual' } })
})

it('requires an explicit schedule repeat unit', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'schedule', schedule: {} } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.schedule.kind')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'schedule', schedule: { kind: 'daily', time: '09:00' } } })
  expect(corrected).toMatchObject({ source: { kind: 'schedule', schedule: { kind: 'daily', time: '09:00' } } })
})

it('validates scheduled time formatting', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, source: { kind: 'schedule', schedule: { kind: 'daily', time: 'night' } } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('source.schedule.time')
  const corrected = TriggerInput.parse({ ...original, source: { kind: 'schedule', schedule: { kind: 'daily', time: '22:30' } } })
  expect(corrected).toMatchObject({ source: { kind: 'schedule', schedule: { kind: 'daily', time: '22:30' } } })
})

it('preserves a deliberate disabled state', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, enabled: 'false' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('enabled')
  const corrected = TriggerInput.parse({ ...original, enabled: false })
  expect(corrected).toMatchObject({ enabled: false })
})

it('bounds persisted trigger names', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, name: 't'.repeat(81) })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('name')
  const corrected = TriggerInput.parse({ ...original, name: 't'.repeat(80) })
  expect(corrected).toMatchObject({ name: 't'.repeat(80) })
})

it('allows space-wide manual triggers without a matter', () => {
  const original = trigger
  const invalid = TriggerInput.safeParse({ ...original, matterId: '' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('matterId')
  const corrected = TriggerInput.parse({ ...original, matterId: null })
  expect(corrected).toMatchObject({ matterId: null })
})
