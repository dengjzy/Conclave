import { expect, it } from 'vitest'
import { roundtripNode } from '../test/workflow-roundtrip-fixture'

it('retains argv-based idle probes', () => {
  const fields = { idleProbe: { command: ['worker', 'status'], requiredEquals: { busy: false } } }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains HTTP idle probes with an explicit idle condition', () => {
  const fields = { idleProbe: { httpPath: '/health', requiredEquals: { state: 'idle' } } }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains read-only MCP stdio services', () => {
  const fields = {
    mcpServices: [{ id: 'lab', title: 'Lab', stdioCommand: ['lab-mcp'], readOnlyRules: [{ tool: 'status' }] }]
  }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains declared MCP write tools', () => {
  const fields = { mcpServices: [{ id: 'lab', title: 'Lab', httpPath: '/lab', writeTools: ['measure'] }] }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains multi-tenant node concurrency', () => {
  const fields = { leaseMode: 'shared', maxConcurrency: 8 }
  expect(roundtripNode(fields)).toMatchObject(fields)
})
