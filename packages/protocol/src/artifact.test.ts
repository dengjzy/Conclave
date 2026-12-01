import { expect, it } from 'vitest'
import { Artifact, MatterAttachment } from './artifact'

const id = '78c5cae4-f414-46ca-a10f-692f7ce6a741'
const file = { id, title: 'Report', uriOrPath: '/tmp/output', spaceId: 'lab', kind: 'report', createdAt: 1 }

it('requires an owner for every published artifact', () => {
  expect(Artifact.safeParse(file).success).toBe(false)
  expect(Artifact.parse({ ...file, matterId: id }).matterId).toBe(id)
})

it('requires a run when an artifact belongs to its step', () => {
  expect(Artifact.safeParse({ ...file, matterId: id, stepRunId: id }).success).toBe(false)
  expect(Artifact.parse({ ...file, runId: id, stepRunId: id }).stepRunId).toBe(id)
})

it('normalizes legacy revision and output names', () => {
  expect(Artifact.parse({ ...file, runId: id })).toMatchObject({ revision: 1, outputName: 'default', digest: null })
  expect(Artifact.safeParse({ ...file, runId: id, revision: 0 }).success).toBe(false)
})

it('accepts named typed revisions for a produced file', () => {
  const artifact = Artifact.parse({ ...file, kind: 'git_commit', runId: id, revision: 2, outputName: 'branchHead' })
  expect(artifact.outputName).toBe('branchHead')
  expect(artifact.kind).toBe('git_commit')
})

it('rejects malformed output names and identities', () => {
  expect(Artifact.safeParse({ ...file, runId: id, outputName: '../output' }).success).toBe(false)
  expect(Artifact.safeParse({ ...file, runId: 'missing' }).success).toBe(false)
})

it('preserves the origin trust of imported attachments', () => {
  const image = { id, kind: 'image', name: 'Capture', pathOrDigest: 'img', byteSize: 1 }
  expect(MatterAttachment.parse(image).untrusted).toBe(false)
  expect(MatterAttachment.parse({ ...image, untrusted: true }).untrusted).toBe(true)
})
