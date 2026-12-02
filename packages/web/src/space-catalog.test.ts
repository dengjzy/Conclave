import { wire, seedSpace, id, space, matter, run, workflow, resource, node, lease, trigger } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { refreshSpace, saveWorkbench, switchSpace, useCore } from './core-store'

type Catalog = ReturnType<typeof useCore.getState>
const catalog = { matters: [matter], runs: [run], workflows: [workflow], resources: [resource], nodes: [node], leases: [lease], triggers: [trigger] }
const methods = { matters: 'matters.list', runs: 'runs.list', workflows: 'workflows.list', resources: 'resources.list', nodes: 'nodes.list', leases: 'nodes.leases', triggers: 'triggers.list' } as const

function reply(connection: ReturnType<typeof wire>, data: Partial<Pick<Catalog, keyof typeof catalog>> = catalog) {
  for (const [key, rows] of Object.entries({ ...catalog, ...data })) {
    const method = Object.entries(methods).find(([field]) => field === key)?.[1]
    if (method) connection.respond(method, rows)
  }
}

it('loads matters from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.matters)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().matters[0]?.title).toBe('Prepare release')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached matters when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { matters: [] })
  await reading
  expect(useCore.getState().matters).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed matters', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.matters, [{ ...catalog.matters[0], stage: null }])
  await reading
  expect(useCore.getState().matters).toEqual(catalog.matters)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads resources from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.resources)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().resources[0]?.uriOrPath).toBe('/repo')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached resources when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { resources: [] })
  await reading
  expect(useCore.getState().resources).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed resources', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.resources, [{ ...catalog.resources[0], kind: 'ssh' }])
  await reading
  expect(useCore.getState().resources).toEqual(catalog.resources)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads nodes from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.nodes)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().nodes[0]?.label).toBe('Bench')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached nodes when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { nodes: [] })
  await reading
  expect(useCore.getState().nodes).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed nodes', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.nodes, [{ ...catalog.nodes[0], status: 'lost' }])
  await reading
  expect(useCore.getState().nodes).toEqual(catalog.nodes)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads workflows from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.workflows)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().workflows[0]?.name).toBe('Release workflow')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached workflows when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { workflows: [] })
  await reading
  expect(useCore.getState().workflows).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed workflows', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.workflows, [{ ...catalog.workflows[0], steps: [] }])
  await reading
  expect(useCore.getState().workflows).toEqual(catalog.workflows)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads runs from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.runs)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().runs[0]?.requestId).toBe('release-request')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached runs when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { runs: [] })
  await reading
  expect(useCore.getState().runs).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed runs', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.runs, [{ ...catalog.runs[0], status: 'paused' }])
  await reading
  expect(useCore.getState().runs).toEqual(catalog.runs)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads triggers from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.triggers)?.params).toEqual({ spaceId: space.id })
  reply(client)
  await reading
  expect(useCore.getState().triggers[0]?.name).toBe('Ship')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached triggers when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { triggers: [] })
  await reading
  expect(useCore.getState().triggers).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed triggers', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.triggers, [{ ...catalog.triggers[0], source: { kind: 'timer' } }])
  await reading
  expect(useCore.getState().triggers).toEqual(catalog.triggers)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('loads leases from the current core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  expect(client.sent.find(row => row.method === methods.leases)?.params).toEqual({})
  reply(client)
  await reading
  expect(useCore.getState().leases[0]?.holderLabel).toBe('Release owner')
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('clears cached leases when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { leases: [] })
  await reading
  expect(useCore.getState().leases).toEqual([])
  expect(useCore.getState().error).toBeNull()
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains the last good space snapshot on malformed leases', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  client.respond(methods.leases, [{ ...catalog.leases[0], status: 'lost' }])
  await reading
  expect(useCore.getState().leases).toEqual(catalog.leases)
  expect(useCore.getState().error).toBeTruthy()
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('filters leases belonging to runs outside this space', async () => {
  seedSpace()
  const client = wire()
  const reading = refreshSpace()
  reply(client, { leases: [
    lease,
    { ...lease, id: id(30), runId: id(29), status: 'unverified' },
    { ...lease, id: id(31), runId: id(29), status: 'released' },
    { ...lease, id: id(32), runId: id(29), nodeId: 'private' }
  ] })
  await reading
  expect(useCore.getState().leases).toEqual([lease])
  expect(useCore.getState().nodeOccupancy).toEqual({ [node.id]: 2 })
  expect(useCore.getState().runs).toEqual([run])
  expect(useCore.getState().workflowRevision).toBe(1)
})

it('retains an active matter while it still exists in the snapshot', async () => {
  seedSpace()
  useCore.setState({ selectedMatterId: matter.id })
  const client = wire()
  const reading = refreshSpace()
  reply(client)
  await reading
  expect(useCore.getState().selectedMatterId).toBe(matter.id)
  expect(useCore.getState().matters).toEqual([matter])
})

it('returns to the board when another client deletes the selected matter', async () => {
  seedSpace()
  useCore.setState({ selectedMatterId: matter.id })
  const client = wire()
  const reading = refreshSpace()
  reply(client, { matters: [] })
  await reading
  expect(useCore.getState().selectedMatterId).toBeNull()
  expect(useCore.getState().matters).toEqual([])
})

it('does not apply replies from a replaced connection', async () => {
  seedSpace()
  const first = wire()
  const reading = refreshSpace()
  const second = wire()
  reply(first, { matters: [] })
  await reading
  expect(useCore.getState().rpc).toBe(second.rpc)
  expect(useCore.getState().matters).toEqual([matter])
  expect(useCore.getState().workflowRevision).toBe(0)
})

it('does not resurrect the first space after switching away', async () => {
  seedSpace()
  useCore.setState({ spaces: [space, { ...space, id: 'other' }] })
  const first = wire()
  const reading = refreshSpace()
  const next = wire()
  switchSpace('other')
  reply(first)
  await reading
  expect(useCore.getState().matters).toEqual([])
  expect(useCore.getState().nodes).toEqual([])
  expect(next.sent[0]?.params).toEqual({ spaceId: 'other' })
})

it('applies overlapping drawer saves to the latest acknowledged workbench', async () => {
  seedSpace()
  const client = wire()
  const nodeChange = saveWorkbench(space.id, { defaultNodeId: node.id })
  const fieldChange = saveWorkbench(space.id, { name: 'Release desk' })
  expect(client.sent.filter(row => row.method === 'workbenchesV2.save')).toHaveLength(1)
  const updated = { ...space, defaultNodeId: node.id, updatedAt: 2 }
  client.respond('workbenchesV2.save', updated)
  await nodeChange
  const second = client.sent.filter(row => row.method === 'workbenchesV2.save').at(1)
  expect(second?.params).toMatchObject({ id: space.id, defaultNodeId: node.id, name: 'Release desk', stages: space.stages })
  client.respond('workbenchesV2.save', { ...updated, name: 'Release desk', updatedAt: 3 })
  await fieldChange
  expect(useCore.getState().spaces[0]).toMatchObject({ defaultNodeId: node.id, name: 'Release desk' })
})
