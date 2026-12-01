import { matter, run, artifact } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { Artifact } from '@conclave/protocol'

it('requires the parent run for a step output', () => {
  const original = artifact
  const invalid = Artifact.safeParse({ ...original, runId: null })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('')
  const corrected = Artifact.parse({ ...original, runId: run.id })
  expect(corrected).toMatchObject({ runId: run.id })
})

it('rejects orphaned artifacts', () => {
  const original = artifact
  const invalid = Artifact.safeParse({ ...original, matterId: null, runId: null, stepRunId: null })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('')
  const corrected = Artifact.parse({ ...original, matterId: matter.id, runId: null, stepRunId: null })
  expect(corrected).toMatchObject({ matterId: matter.id, runId: null, stepRunId: null })
})
