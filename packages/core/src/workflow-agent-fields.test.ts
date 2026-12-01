import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('retains custom agent model and effort', () => {
  const fields = {
    steps: [
      { kind: 'agent', key: 'write', title: 'Write', agent: { agent: 'claude', model: 'sonnet', effort: 'high' } }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains an agent instruction suffix and read-only mode', () => {
  const fields = {
    steps: [
      {
        kind: 'agent',
        key: 'scan',
        title: 'Scan',
        agent: { instructionSuffix: 'Inspect the catalog', permissionMode: 'readOnly' }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains a runtime host and MCP node association', () => {
  const fields = {
    steps: [
      {
        kind: 'agent',
        key: 'inspect',
        title: 'Inspect',
        agent: { hostNodeId: 'local', mcpNodeIds: ['remote'], leaseNodeIds: ['lab'] }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains a step resource allowlist', () => {
  const fields = {
    steps: [
      { kind: 'agent', key: 'write', title: 'Write', agent: { resourceIds: ['84dd2dcc-0fa5-479c-a6a0-0d8146092154'] } }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
