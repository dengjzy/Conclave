import { afterEach, beforeEach, expect, it } from 'vitest'
import { MatterInput, Node, TriggerInput, WorkflowSpaceInput, WorkflowDefinition } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { WorkflowCatalog } from './workflow-catalog'
import { NodeRegistry } from './node-registry'
import { WorkflowTriggers } from './workflow-triggers'
import { gate, repoId, saveResource } from '../test/workflow-roundtrip-fixture'

let store: CoreDatabase
let catalog: WorkflowCatalog
let nodes: NodeRegistry
let triggers: WorkflowTriggers
beforeEach(() => {
  store = new CoreDatabase(':memory:')
  catalog = new WorkflowCatalog(store.database())
  nodes = new NodeRegistry(store.database())
  triggers = new WorkflowTriggers(
    catalog,
    () => {
      throw new Error('unexpected dispatch')
    },
    () => {}
  )
  catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio' }))
})
afterEach(() => {
  triggers.stop()
  store.close()
})

const draft = () => catalog.saveMatter(MatterInput.parse({ spaceId: 'studio', title: 'Review', stage: 'open' }))
const publish = () =>
  catalog.saveWorkflow(WorkflowDefinition.parse({ id: 'publish', spaceId: 'studio', name: 'Publish', steps: [gate] }))

it('protects the default space', () => {
  expect(() => catalog.remove('workbench_spaces_v2', 'default')).toThrow('cannot-delete-default-space')
  expect(catalog.spaces().map((s) => s.id)).toEqual(['default', 'studio'])
})

it('rejects a matter in a missing space', () => {
  expect(() => catalog.saveMatter(MatterInput.parse({ spaceId: 'gone', title: 'Missing', stage: 'open' }))).toThrow(
    'space-not-found'
  )
  expect(catalog.matters('gone')).toEqual([])
})

it('refuses to move an existing matter into another space', () => {
  const matter = draft()
  expect(() => catalog.saveMatter({ ...matter, spaceId: 'default' })).toThrow('space-mismatch')
  expect(catalog.matters('studio')).toEqual([matter])
  expect(catalog.matters('default')).toEqual([])
})

it('keeps resources scoped to their owner', () => {
  const resource = saveResource(catalog, {})
  expect(() => saveResource(catalog, { spaceId: 'default' })).toThrow('space-mismatch')
  expect(catalog.resource(resource.id)).toEqual(resource)
})

it('refuses a resource bound to an unknown node', () => {
  expect(() => saveResource(catalog, { nodeId: 'missing' })).toThrow('node-not-found')
  expect(catalog.resources('studio')).toEqual([])
})

it('checks node admission when an editor saves a resource', () => {
  nodes.save(
    Node.parse({ id: 'isolated', label: 'Isolated', allowedSpaces: ['default'], transport: { kind: 'local' } })
  )
  expect(() => saveResource(catalog, { nodeId: 'isolated' })).toThrow('node-space-mismatch')
  expect(catalog.resources('studio')).toEqual([])
})

it('refuses a foreign resource association', () => {
  saveResource(catalog, { spaceId: 'default' })
  expect(() =>
    catalog.saveMatter(MatterInput.parse({ spaceId: 'studio', title: 'Foreign', stage: 'open', resourceIds: [repoId] }))
  ).toThrow('resource-space-mismatch')
  expect(catalog.matters('studio')).toEqual([])
})

it('protects a resource referenced by a matter', () => {
  saveResource(catalog, {})
  const matter = catalog.saveMatter({ ...draft(), resourceIds: [repoId] })
  expect(() => catalog.remove('resources', repoId)).toThrow('resource-in-use')
  expect(catalog.matter(matter.id).resourceIds).toEqual([repoId])
})

it('keeps a space that owns a resource', () => {
  saveResource(catalog, {})
  expect(() => catalog.remove('workbench_spaces_v2', 'studio')).toThrow('space-in-use')
  expect(catalog.resources('studio').map((r) => r.id)).toEqual([repoId])
})

it('retains spaces with local or routed terminals until their records are closed', () => {
  catalog.db.prepare(`INSERT INTO terminals (id, session_id, cwd, title, created_at, space_id)
    VALUES ('local-terminal', 'session', '/checkout', 'Shell', 1, 'studio')`).run()
  expect(() => catalog.remove('workbench_spaces_v2', 'studio')).toThrow('space-in-use')
  catalog.db.prepare('DELETE FROM terminals').run()
  catalog.db.prepare(`INSERT INTO federated_routes (id, kind, node_id, remote_id, space_id, state_json)
    VALUES ('routed-terminal', 'terminal', 'remote', 'remote-terminal', 'studio', '{}')`).run()
  expect(() => catalog.remove('workbench_spaces_v2', 'studio')).toThrow('space-in-use')
  catalog.db.prepare('DELETE FROM federated_routes').run()
  catalog.remove('workbench_spaces_v2', 'studio')
  expect(catalog.spaces().map(space => space.id)).toEqual(['default'])
})

it('keeps a workflow referenced by a trigger', () => {
  publish()
  const trigger = triggers.save(
    TriggerInput.parse({ spaceId: 'studio', name: 'Run', workflowId: 'publish', source: { kind: 'manual' } })
  )
  expect(() => catalog.remove('workflows', 'publish')).toThrow('workflow-in-use')
  expect(triggers.get(trigger.id)).toEqual(trigger)
})

it('checks the workflow owner when editing a trigger', () => {
  publish()
  expect(() =>
    triggers.save(
      TriggerInput.parse({ spaceId: 'default', name: 'Mismatch', workflowId: 'publish', source: { kind: 'manual' } })
    )
  ).toThrow('workflow-space-mismatch')
  expect(triggers.list('default')).toEqual([])
})

it('keeps a matter with a trigger', () => {
  const matter = draft()
  publish()
  const trigger = triggers.save(
    TriggerInput.parse({
      spaceId: 'studio',
      name: 'Run',
      workflowId: 'publish',
      matterId: matter.id,
      source: { kind: 'manual' }
    })
  )
  expect(() => catalog.remove('matters', matter.id)).toThrow('matter-in-use')
  expect(triggers.list('studio')).toEqual([trigger])
  expect(catalog.matter(matter.id)).toEqual(matter)
})

it('keeps the resource host until its final resource is removed', () => {
  nodes.save(Node.parse({ id: 'worker', label: 'Worker', transport: { kind: 'local' } }))
  const resource = saveResource(catalog, { nodeId: 'worker' })
  expect(() => nodes.delete('worker')).toThrow('node-in-use')
  expect(catalog.resource(resource.id).nodeId).toBe('worker')
  catalog.remove('resources', resource.id)
  nodes.delete('worker')
  expect(() => nodes.get('worker')).toThrow('node-not-found')
})

it('checks workspace node admission and protects a selected MCP node', () => {
  nodes.save(Node.parse({ id: 'bench', label: 'Bench', allowedSpaces: ['studio'], transport: { kind: 'local' } }))
  expect(() =>
    catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'default', name: 'General', mcpNodeIds: ['bench'] }))
  ).toThrow('node-space-mismatch')
  expect(() =>
    catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', defaultNodeId: 'missing' }))
  ).toThrow('node-not-found')
  catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', mcpNodeIds: ['bench'] }))
  expect(() => nodes.delete('bench')).toThrow('node-in-use')
  expect(nodes.get('bench').allowedSpaces).toEqual(['studio'])
})

it('requires a workspace workflow to be available within that space', () => {
  publish()
  expect(() =>
    catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'default', name: 'Other', workflowIds: ['publish'] }))
  ).toThrow('workflow-space-mismatch')
  catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', workflowIds: ['publish'] }))
  expect(() => catalog.remove('workflows', 'publish')).toThrow('workflow-in-use')
  expect(catalog.workflows('studio').map((workflow) => workflow.id)).toEqual(['publish'])
})
