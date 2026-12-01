import { expect, it } from 'vitest'
import { roundtripMatter } from '../test/workflow-roundtrip-fixture'

it('retains associated workspace resources', () => {
  const fields = { resourceIds: ['84dd2dcc-0fa5-479c-a6a0-0d8146092154'] }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains Markdown details', () => {
  const fields = { body: '# Review\n\nSee the linked changes.' }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains space-defined stage keys', () => {
  const fields = { stage: 'editorial-review' }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains custom field values', () => {
  const fields = { customFields: { board: 'atlas', release: 'R2' } }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains an explicit triage state', () => {
  const fields = { triage: true }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains an archive timestamp', () => {
  const fields = { archivedAt: 2900 }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})
