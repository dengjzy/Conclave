import { artifact, wire, id } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { Artifact } from '@conclave/protocol'

it('requires a named output identifier', () => {
  const original = artifact
  const invalid = Artifact.safeParse({ ...original, outputName: 'release report' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('outputName')
  const corrected = Artifact.parse({ ...original, outputName: 'releaseReport' })
  expect(corrected).toMatchObject({ outputName: 'releaseReport' })
})

it('bounds revisions to positive integers', () => {
  const original = artifact
  const invalid = Artifact.safeParse({ ...original, revision: 0 })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('revision')
  const corrected = Artifact.parse({ ...original, revision: 2 })
  expect(corrected).toMatchObject({ revision: 2 })
})

it('reads distinct revisions of one step output through the v19 artifact client', async () => {
  const client = wire()
  const earlier = { ...artifact, id: id(75), revision: 1, digest: 'before' }
  const later = { ...artifact, id: id(76), revision: 2, digest: 'after' }
  const query = { spaceId: artifact.spaceId, matterId: artifact.matterId ?? undefined }
  const reading = client.rpc.call('artifacts.list', query)
  expect(client.sent[0]?.method).toBe('artifacts.list')
  expect(client.sent[0]?.params).toEqual(query)
  client.respond('artifacts.list', [later, earlier])
  const rows = await reading
  expect(rows.map(row => row.id)).toEqual([later.id, earlier.id])
  expect(rows.map(row => row.revision)).toEqual([2, 1])
  expect(rows.map(row => row.digest)).toEqual(['after', 'before'])
  expect(rows.every(row => row.stepRunId === artifact.stepRunId)).toBe(true)
  expect(rows.every(row => row.outputName === artifact.outputName)).toBe(true)
})
