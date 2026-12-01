import { run, step, lease } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { NodeLease } from '@conclave/protocol'

it('rejects unrecognized lease state', () => {
  const original = lease
  const invalid = NodeLease.safeParse({ ...original, status: 'pending' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('status')
  const corrected = NodeLease.parse({ ...original, status: 'unverified' })
  expect(corrected).toMatchObject({ status: 'unverified' })
})

it('requires verification notes within the database limit', () => {
  const original = lease
  const invalid = NodeLease.safeParse({ ...original, verifyNote: 'a'.repeat(1001) })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('verifyNote')
  const corrected = NodeLease.parse({ ...original, verifyNote: 'Manual readback' })
  expect(corrected).toMatchObject({ verifyNote: 'Manual readback' })
})

it('requires a run UUID', () => {
  const original = lease
  const invalid = NodeLease.safeParse({ ...original, runId: 'job' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('runId')
  const corrected = NodeLease.parse({ ...original, runId: run.id })
  expect(corrected).toMatchObject({ runId: run.id })
})

it('requires a bound step UUID', () => {
  const original = lease
  const invalid = NodeLease.safeParse({ ...original, stepRunId: 'flash' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('stepRunId')
  const corrected = NodeLease.parse({ ...original, stepRunId: step.id })
  expect(corrected).toMatchObject({ stepRunId: step.id })
})

it('does not accept nonnumeric release time', () => {
  const original = lease
  const invalid = NodeLease.safeParse({ ...original, releasedAt: 'today' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('releasedAt')
  const corrected = NodeLease.parse({ ...original, releasedAt: 15 })
  expect(corrected).toMatchObject({ releasedAt: 15 })
})
