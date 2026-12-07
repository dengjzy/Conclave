import { expect, it } from 'vitest'
import type { RpcParams } from '@conclave/protocol'
import { legacyId, retiredError, retiredWireFixture } from '../test/retired-wire-fixture'

const core = retiredWireFixture()
const node = { id: 'bench', label: 'Bench', transport: { kind: 'local' }, allowedSpaces: ['default'] } as const
const bench: RpcParams<'nodes.save'> = { ...node, allowedSpaces: ['default'] }

it('lists the local Core node without a workflow engine', async () => {
  expect(await core.live('nodes.list', { spaceId: 'default' })).toEqual([expect.objectContaining({ id: 'local', status: 'online' })])
})

it('stores and reads the registered node metadata', async () => {
  const saved = await core.live('nodes.save', bench)
  expect(saved).toMatchObject(node)
  expect(await core.live('nodes.get', { id: bench.id })).toEqual(saved)
})

it('filters the node registry by the requested space', async () => {
  await core.live('nodes.save', bench)
  const space = await core.live('workbenchesV2.save', { id: 'private', name: 'Private' })
  expect((await core.live('nodes.list', { spaceId: space.id })).map(n => n.id)).toEqual(['local'])
})

it('deletes an unreferenced node without changing other nodes', async () => {
  await core.live('nodes.save', bench)
  expect(await core.live('nodes.delete', { id: bench.id })).toEqual({ ok: true })
  expect((await core.live('nodes.list', {})).map(n => n.id)).toEqual(['local'])
})

it('preserves the node a space selects by default', async () => {
  await core.live('nodes.save', bench)
  const [space] = await core.live('workbenchesV2.list', {})
  await core.live('workbenchesV2.save', { ...space!, defaultNodeId: bench.id })
  expect(await core.raw('nodes.delete', { id: bench.id })).toEqual(retiredError('node-in-use'))
  expect((await core.live('workbenchesV2.list', {}))[0]?.defaultNodeId).toBe(bench.id)
})

it('does not seed saved views or recipes when saving a space', async () => {
  const count = (table: string) => core.db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count
  const initial = ['saved_workbench_views', 'launch_recipes'].map(count)
  expect(await core.live('workbenchesV2.save', { id: 'minimal', name: 'Minimal' })).toMatchObject({ id: 'minimal', defaultNodeId: 'local' })
  expect(['saved_workbench_views', 'launch_recipes'].map(count)).toEqual(initial)
})

it('runs the local node connection test without creating a lease', async () => {
  expect(await core.live('nodes.testConnection', { id: 'local' })).toMatchObject({ id: 'local', status: 'online' })
  expect(core.db.prepare('SELECT * FROM node_leases').all()).toEqual([])
})

it('inspects a node without a run binding', async () => {
  expect(await core.live('nodes.inspect', { id: 'local' })).toMatchObject({ id: 'local', status: 'online' })
})

it('rejects v19 lease reads on the registered node', async () => {
  await core.live('nodes.save', bench)
  expect(await core.call('nodes.leases', { nodeId: bench.id }, 'node_leases')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not reverify old workflow leases', async () => {
  expect(await core.call('nodes.verifyLease', { leaseId: legacyId }, 'node_leases')).toEqual(retiredError('workflow-runs-retired'))
})

it('does not force-release old workflow leases', async () => {
  expect(await core.call('nodes.forceReleaseLease', { leaseId: legacyId, note: 'Old holder' }, 'node_leases')).toEqual(retiredError('workflow-runs-retired'))
})

it('rejects node-bound and resource-bound workflow MCP resolution', async () => {
  const binding = { runId: legacyId, stepRunId: legacyId }
  expect(await core.call('nodes.resolveMcp', { ...binding, id: bench.id })).toEqual(retiredError('workflow-runs-retired'))
  expect(await core.call('resources.resolveMcp', { ...binding, id: legacyId })).toEqual(retiredError('workflow-runs-retired'))
})
