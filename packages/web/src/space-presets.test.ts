import { resource, space } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { WorkflowSpaceInput } from '@conclave/protocol'

it('requires unique-addressable field keys', () => {
  const original = space
  const invalid = WorkflowSpaceInput.safeParse({ ...original, fields: [{ key: 'Bad field', label: 'Board', type: 'text' }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('fields.0.key')
  const corrected = WorkflowSpaceInput.parse({ ...original, fields: [{ key: 'board', label: 'Board', type: 'text' }] })
  expect(corrected).toMatchObject({ fields: [{ key: 'board', label: 'Board', type: 'text' }] })
})

it('requires a resource UUID for preset associations', () => {
  const original = space
  const invalid = WorkflowSpaceInput.safeParse({ ...original, resourceIds: ['repository'] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('resourceIds.0')
  const corrected = WorkflowSpaceInput.parse({ ...original, resourceIds: [resource.id] })
  expect(corrected).toMatchObject({ resourceIds: [resource.id] })
})
