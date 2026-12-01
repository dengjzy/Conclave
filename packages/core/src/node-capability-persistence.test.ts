import { expect, it } from 'vitest'
import { Node } from '@conclave/protocol'
import { NodeRegistry } from './node-registry'
import { reopenCatalog, roundtripNode } from '../test/workflow-roundtrip-fixture'

it('retains caller-idempotent capability declarations', () => {
  const fields = {
    capabilities: [
      { id: 'build.test', title: 'Build', command: ['ninja', 'check'], idempotentByCallerRunId: true, timeoutMs: 9000 }
    ]
  }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains the exclusive lease setting and concurrency', () => {
  const fields = { leaseMode: 'exclusive', maxConcurrency: 1 }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains allowed spaces and the shared mount root', () => {
  const fields = { allowedSpaces: ['studio'], sharedMountRoot: '/mnt/lab' }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains the last observed health and observation time', () => {
  const fields = { status: 'degraded', lastSeenAt: 1234 }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it.each(['unknown', 'online', 'offline', 'degraded'] as const)(
  'keeps %s node health, capabilities and admission settings across a settings edit',
  (status) => {
    const node = reopenCatalog(
      (catalog) => {
        const registry = new NodeRegistry(catalog.db)
        const initial = registry.save(
          Node.parse({
            id: 'rig',
            label: 'Rig',
            transport: { kind: 'local' },
            status,
            lastSeenAt: status === 'unknown' ? null : 123,
            capabilities: [{ id: 'test.run', title: 'Run', command: ['test', 'long argument'] }],
            allowedSpaces: ['studio'],
            supportsAgentHost: true
          })
        )
        expect(initial.capabilities[0]?.idempotentByCallerRunId).toBe(false)
        expect(initial.capabilities[0]?.timeoutMs).toBe(600000)
        const edited = registry.save({ ...initial, label: 'Renamed rig' })
        expect(registry.leases(edited.id)).toEqual([])
        return edited
      },
      (catalog, saved) => new NodeRegistry(catalog.db).get(saved.id)
    )
    expect(node.label).toBe('Renamed rig')
    expect(node.status).toBe(status)
    expect(node.lastSeenAt).toBe(status === 'unknown' ? null : 123)
    expect(node.capabilities[0]?.command).toEqual(['test', 'long argument'])
    expect(node.allowedSpaces).toEqual(['studio'])
  }
)
