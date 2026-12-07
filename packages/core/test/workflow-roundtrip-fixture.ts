import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect } from 'vitest'
import { MatterInput, ResourceInput, WorkflowSpaceInput, WorkflowDefinition, Node } from '@conclave/protocol'
import { CoreDatabase } from '../src/core-database'
import { WorkflowCatalog } from '../src/workflow-catalog'
import { NodeRegistry } from '../src/node-registry'

export function reopenCatalog<T>(
  save: (catalog: WorkflowCatalog) => T,
  read: (catalog: WorkflowCatalog, saved: T) => T
): T {
  const dir = mkdtempSync(path.join(tmpdir(), 'conclave-roundtrip-'))
  const file = path.join(dir, 'core.db')
  let handle = new CoreDatabase(file)
  try {
    const catalog = new WorkflowCatalog(handle.database())
    new NodeRegistry(handle.database())
    catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio' }))
    const saved = save(catalog)
    expect(handle.database().prepare('PRAGMA foreign_key_check').all()).toEqual([])
    handle.close()
    handle = new CoreDatabase(file)
    const restored = read(new WorkflowCatalog(handle.database()), saved)
    expect(restored).toEqual(saved)
    expect(handle.database().prepare('PRAGMA user_version').get()?.user_version).toBe(78)
    return restored
  } finally {
    handle.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export const repoId = '84dd2dcc-0fa5-479c-a6a0-0d8146092154'

export function saveResource(catalog: WorkflowCatalog, fields: object) {
  return catalog.saveResource(
    ResourceInput.parse({
      id: repoId,
      spaceId: 'studio',
      kind: 'directory',
      label: 'Assets',
      uriOrPath: '/assets',
      defaultAccess: 'read_only',
      ...fields
    })
  )
}

export function roundtripResource(fields: object) {
  return reopenCatalog(
    (cat) => saveResource(cat, fields),
    (cat, saved) => {
      expect(cat.resources('studio')).toContainEqual(saved)
      expect(cat.resources('default').some((row) => row.id === saved.id)).toBe(saved.spaceId === null)
      return cat.resource(saved.id)
    }
  )
}

export function roundtripMatter(fields: object) {
  return reopenCatalog(
    (cat) => {
      saveResource(cat, {})
      return cat.saveMatter(MatterInput.parse({ spaceId: 'studio', title: 'Review', stage: 'new', ...fields }))
    },
    (cat, saved) => {
      expect(cat.matters('default')).toHaveLength(0)
      expect(cat.matters('studio')).toEqual([saved])
      return cat.matter(saved.id)
    }
  )
}

export function roundtripSpace(fields: object) {
  return reopenCatalog(
    (cat) => {
      saveResource(cat, {})
      cat.saveWorkflow(WorkflowDefinition.parse({ id: 'publish', spaceId: 'studio', name: 'Publish', steps: [gate] }))
      return cat.saveSpace(WorkflowSpaceInput.parse({ id: 'studio', name: 'Studio', ...fields }))
    },
    (cat, saved) => {
      expect(cat.spaces().map((space) => space.id)).toEqual(['default', 'studio'])
      expect(cat.defaultsFor('studio').spaceId).toBe('studio')
      return cat.spaces().find((space) => space.id === saved.id)!
    }
  )
}

export function roundtripNode(fields: object) {
  return reopenCatalog(
    (cat) =>
      new NodeRegistry(cat.db).save(
        Node.parse({
          id: 'worker',
          label: 'Worker',
          transport: { kind: 'local' },
          ...fields
        })
      ),
    (cat, saved) => {
      const nodes = new NodeRegistry(cat.db)
      expect(nodes.list().map((node) => node.id)).toEqual(['local', 'worker'])
      expect(nodes.leases(saved.id)).toEqual([])
      return nodes.get(saved.id)
    }
  )
}

export const gate = { key: 'review', title: 'Review', kind: 'gate', gate: { prompt: 'Publish?' } } as const

export function roundtripWorkflow(fields: object) {
  return reopenCatalog(
    (cat) =>
      cat.saveWorkflow(
        WorkflowDefinition.parse({
          id: 'publish',
          spaceId: 'studio',
          name: 'Publish',
          steps: [gate],
          ...fields
        })
      ),
    (cat, saved) => {
      expect(cat.workflows('studio')).toEqual([saved])
      expect(cat.workflows('default').length).toBe(saved.spaceId === null ? 1 : 0)
      return cat.workflow(saved.id)
    }
  )
}
