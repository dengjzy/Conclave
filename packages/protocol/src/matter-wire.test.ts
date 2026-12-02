import { expect, it } from 'vitest'
import { Matter } from './matter'
import { Artifact, MatterAttachment } from './artifact'
import { rpcSchemas } from './rpc'

const id = 'a9c642e1-3c91-457d-b402-b52f3d41b6fd'
const item = { spaceId: 'lab', stage: 'new', title: 'Check report' }
const save = rpcSchemas['matters.save'].params
const step = { stepRunId: id }
const ref = { connectorId: 'tracker', externalKey: 'CHECK-3', url: null, snapshotMarkdown: 'Original', fetchedAt: 1 }

it('preserves valid canonical git references for conversation project starts', () => {
  const isStartRef = (branch: string) => rpcSchemas['conversations.create'].params.safeParse({ agent: 'claude', projectPaths: ['/workspace'], branch }).success
  for (const value of ['HEAD', 'refs/heads/release/2.4', 'refs/remotes/origin/main']) expect(isStartRef(value)).toBe(true)
  for (const value of ['main', 'origin/main', 'refs/tags/v1', '--upload-pack=x', 'refs/heads/a b', 'refs/heads/']) expect(isStartRef(value)).toBe(false)
})

it('requires a matter title and space while allowing a server-assigned identity', () => {
  expect(save.parse(item).id).toBeUndefined()
  expect(save.parse({ ...item, id }).id).toBe(id)
  expect(save.safeParse({ ...item, spaceId: undefined }).success).toBe(false)
  expect(save.safeParse({ ...item, stage: undefined }).success).toBe(false)
  expect(save.safeParse({ ...item, id: 'bad' }).success).toBe(false)
})

it('bounds and trims titles before requests leave the client', () => {
  expect(save.parse({ ...item, title: '  Review  ' }).title).toBe('Review')
  expect(save.safeParse({ ...item, title: '' }).success).toBe(false)
  expect(save.safeParse({ ...item, title: '   ' }).success).toBe(false)
  expect(save.safeParse({ ...item, title: 'a'.repeat(201) }).success).toBe(false)
  expect(save.parse({ ...item, title: 'a'.repeat(200) }).title).toHaveLength(200)
})

it('preserves domain-defined stages and types on the shared contract', () => {
  expect(save.parse(item).kind).toBe('item')
  expect(save.parse({ ...item, kind: 'firmware' }).kind).toBe('firmware')
  expect(save.parse({ ...item, stage: 'peer review' }).stage).toBe('peer review')
  expect(save.safeParse({ ...item, kind: '' }).success).toBe(false)
  expect(save.safeParse({ ...item, kind: 'x'.repeat(49) }).success).toBe(false)
})

it('validates custom fields against their stored string representation', () => {
  expect(save.parse(item).customFields).toEqual({})
  expect(save.parse({ ...item, customFields: { board: 'Volteer', revision: '2' } }).customFields.board).toBe('Volteer')
  expect(save.safeParse({ ...item, customFields: { revision: 2 } }).success).toBe(false)
  expect(save.safeParse({ ...item, customFields: null }).success).toBe(false)
})

it('keeps records linkable to resources from a workspace', () => {
  expect(save.parse(item).resourceIds).toEqual([])
  expect(save.parse({ ...item, resourceIds: [id] }).resourceIds).toEqual([id])
  expect(save.safeParse({ ...item, resourceIds: ['project folder'] }).success).toBe(false)
  expect(save.safeParse({ ...item, resourceIds: id }).success).toBe(false)
})

it('reads the source snapshot when present', () => {
  expect(save.parse(item).externalRef).toBeNull()
  expect(save.parse({ ...item, externalRef: ref }).externalRef).toEqual(ref)
  expect(save.safeParse({ ...item, externalRef: { ...ref, fetchedAt: 'yesterday' } }).success).toBe(false)
  expect(save.safeParse({ ...item, externalRef: { ...ref, snapshotMarkdown: 'a'.repeat(50001) } }).success).toBe(false)
})

it('stores attachment metadata without crossing the web/files process boundary', () => {
  const file = { id, kind: 'log', name: 'Build log', pathOrDigest: '/work/build.log', byteSize: 54 }
  expect(save.parse(item).attachments).toEqual([])
  expect(save.parse({ ...item, attachments: [file] }).attachments[0]?.byteSize).toBe(54)
  expect(MatterAttachment.safeParse({ ...file, kind: 'link' }).success).toBe(false)
  expect(MatterAttachment.safeParse({ ...file, byteSize: -4 }).success).toBe(false)
  expect(MatterAttachment.safeParse({ ...file, name: 'x'.repeat(261) }).success).toBe(false)
})

it('returns core-assigned timestamps and archived state on a persisted matter', () => {
  expect(Matter.safeParse({ ...item, id }).success).toBe(false)
  const record = Matter.parse({ ...item, id, createdAt: 1, updatedAt: 2 })
  expect(record.archivedAt).toBeNull()
  expect(record.triage).toBe(false)
  expect(record.body).toBe('')
  expect(Matter.parse({ ...record, archivedAt: 3 }).archivedAt).toBe(3)
})

it('reads Phase A matter records with optional metadata absent and retains later updates', () => {
  const read = rpcSchemas['matters.get'].result
  const legacy = { ...item, id, createdAt: 1, updatedAt: 1 }
  const restored = read.parse(legacy)
  expect(restored.kind).toBe('item')
  expect(restored.attachments).toEqual([])
  expect(restored.resourceIds).toEqual([])
  expect(restored.customFields).toEqual({})
  expect(restored.externalRef).toBeNull()
  const update = { ...restored, archivedAt: 9, body: 'Checked', triage: true, customFields: { status: 'Ready' }, updatedAt: 10 }
  const [fromList] = rpcSchemas['matters.list'].result.parse([update])
  expect(fromList).toEqual(read.parse(update))
  expect(fromList?.archivedAt).toBe(9)
  expect(fromList?.customFields.status).toBe('Ready')
  expect(read.safeParse({ ...update, updatedAt: null }).success).toBe(false)
})

it('uses a run reference to read a matter timeline without acquiring a peer identity', () => {
  const messages = rpcSchemas['peer.messages'].params
  expect(messages.parse({ runId: id })).toEqual({ runId: id })
  expect(messages.safeParse({ stepRunId: id }).success).toBe(false)
  expect(messages.safeParse({ matterId: id }).success).toBe(false)
  expect(messages.safeParse({ runId: 'other space' }).success).toBe(false)
  expect(rpcSchemas['peer.list'].params.safeParse({ runId: id }).success).toBe(false)
  expect(rpcSchemas['peer.done'].params.safeParse({ runId: id, summary: 'Read' }).success).toBe(false)
})

it('requires a valid workspace filter for collection RPCs', () => {
  expect(rpcSchemas['matters.list'].params.safeParse({}).success).toBe(false)
  expect(rpcSchemas['resources.list'].params.safeParse({ spaceId: 'Lab Space' }).success).toBe(false)
  expect(rpcSchemas['runs.list'].params.parse({ spaceId: 'lab', matterId: id })).toMatchObject({ matterId: id })
  expect(rpcSchemas['triggers.list'].params.parse({ spaceId: 'lab' })).toEqual({ spaceId: 'lab' })
  expect(rpcSchemas['workflows.list'].params.safeParse({ spaceId: '../lab' }).success).toBe(false)
})

it('serializes a repeatable start tied to the matter and workflow', () => {
  const start = { matterId: id, spaceId: 'lab', workflowId: 'review', requestId: 'first-start' }
  expect(rpcSchemas['runs.start'].params.parse(start)).toEqual(start)
  expect(rpcSchemas['runs.start'].params.parse({ ...start, targetNodeId: 'ssh-worker-1' }).targetNodeId).toBe('ssh-worker-1')
  expect(rpcSchemas['runs.start'].params.safeParse({ ...start, requestId: '' }).success).toBe(false)
  expect(rpcSchemas['runs.start'].params.safeParse({ ...start, matterId: 'missing' }).success).toBe(false)
  expect(rpcSchemas['runs.start'].params.safeParse({ ...start, workflowId: '../review' }).success).toBe(false)
})

it('addresses an approval to one step execution', () => {
  expect(rpcSchemas['runs.approve'].params.parse(step)).toEqual(step)
  expect(rpcSchemas['runs.approve'].params.safeParse({ runId: id }).success).toBe(false)
  expect(rpcSchemas['runs.approve'].params.safeParse({ stepKey: 'check' }).success).toBe(false)
  expect(rpcSchemas['runs.approve'].params.safeParse({ stepRunId: '' }).success).toBe(false)
})

it('requires a recorded reason when settling verification', () => {
  const verify = rpcSchemas['runs.verifyStep'].params
  expect(verify.parse({ ...step, note: ' flash verified ', outcome: 'succeeded' }).note).toBe('flash verified')
  expect(verify.parse({ ...step, note: 'Check failed', outcome: 'failed' }).outcome).toBe('failed')
  expect(verify.safeParse({ ...step, note: '', outcome: 'succeeded' }).success).toBe(false)
  expect(verify.safeParse({ ...step, note: 'Later', outcome: 'paused' }).success).toBe(false)
})

it('models pause and resume explicitly for one step', () => {
  const pending = rpcSchemas['runs.setHumanPending'].params
  expect(pending.parse({ ...step, pending: true }).pending).toBe(true)
  expect(pending.parse({ ...step, pending: false }).pending).toBe(false)
  expect(pending.safeParse(step).success).toBe(false)
  expect(pending.safeParse({ ...step, pending: 'false' }).success).toBe(false)
})

it('distinguishes retrying a step from cancelling the whole run', () => {
  expect(rpcSchemas['runs.retry'].params.parse(step)).toEqual(step)
  expect(rpcSchemas['runs.retry'].params.safeParse({ id }).success).toBe(false)
  expect(rpcSchemas['runs.cancel'].params.parse({ id })).toEqual({ id })
  expect(rpcSchemas['runs.cancel'].params.safeParse(step).success).toBe(false)
})

it('uses stable event IDs to fire triggers exactly once in the engine', () => {
  const fire = rpcSchemas['triggers.fire'].params
  expect(fire.parse({ id, eventId: 'click-7' })).toEqual({ id, eventId: 'click-7' })
  expect(fire.safeParse({ id }).success).toBe(false)
  expect(fire.safeParse({ id, eventId: 'x'.repeat(121) }).success).toBe(false)
  expect(fire.safeParse({ eventId: 'click-7' }).success).toBe(false)
})

it('scopes artifact queries to one matter, run, or step', () => {
  const list = rpcSchemas['artifacts.list'].params
  expect(list.parse({ spaceId: 'lab', matterId: id }).matterId).toBe(id)
  expect(list.parse({ spaceId: 'lab', runId: id }).runId).toBe(id)
  expect(list.parse({ spaceId: 'lab', stepRunId: id }).stepRunId).toBe(id)
  expect(list.safeParse({ runId: id }).success).toBe(false)
  expect(list.safeParse({ spaceId: 'lab', matterId: 'task' }).success).toBe(false)
})

it('retains artifact ownership, digest and revision in a run result', () => {
  const wire = { id, spaceId: 'lab', runId: id, stepRunId: id, matterId: id, title: 'Transcript', kind: 'transcript', uriOrPath: 'conclave://transcript/input', digest: 'sha', createdAt: 3 }
  const result = Artifact.parse(wire)
  expect(result.runId).toBe(id)
  expect(result.matterId).toBe(id)
  expect(result.digest).toBe('sha')
  expect(result.revision).toBe(1)
  expect(result.kind).toBe('transcript')
})
