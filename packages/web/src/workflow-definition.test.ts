import { workflow } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { WorkflowDefinition } from '@conclave/protocol'

it('requires at least one step', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps')
  const corrected = WorkflowDefinition.parse({ ...original, steps: workflow.steps })
  expect(corrected).toMatchObject({ steps: workflow.steps })
})

it('requires a unique workflow identifier without whitespace', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, id: 'release workflow' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('id')
  const corrected = WorkflowDefinition.parse({ ...original, id: 'release:workflow' })
  expect(corrected).toMatchObject({ id: 'release:workflow' })
})

it('rejects repeated step keys', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [workflow.steps[0], workflow.steps[0]] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps.1.key')
  const corrected = WorkflowDefinition.parse({ ...original, steps: workflow.steps })
  expect(corrected).toMatchObject({ steps: workflow.steps })
})

it('requires human approval text', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [{ kind: 'gate', key: 'review', title: 'Review', gate: { prompt: '' } }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps.0.gate.prompt')
  const corrected = WorkflowDefinition.parse({ ...original, steps: workflow.steps })
  expect(corrected).toMatchObject({ steps: workflow.steps })
})

it('requires exec argv or a named capability', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: {} }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps.0.exec')
  const corrected = WorkflowDefinition.parse({ ...original, steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: { command: ['build'] } }] })
  expect(corrected).toMatchObject({ steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: { command: ['build'] } }] })
})

it('rejects ambiguous exec targets', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: { capabilityId: 'build', command: ['build'] } }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps.0.exec')
  const corrected = WorkflowDefinition.parse({ ...original, steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: { capabilityId: 'build' } }] })
  expect(corrected).toMatchObject({ steps: [{ kind: 'exec', key: 'build', title: 'Build', exec: { capabilityId: 'build' } }] })
})

it('requires all workflow retry targets to exist', () => {
  const original = workflow
  const invalid = WorkflowDefinition.safeParse({ ...original, steps: [{ ...workflow.steps[0], onFailStep: 'former-step', maxRetries: 1 }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('steps.0.onFailStep')
  const corrected = WorkflowDefinition.parse({ ...original, steps: workflow.steps })
  expect(corrected).toMatchObject({ steps: workflow.steps })
})
