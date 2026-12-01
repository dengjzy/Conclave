import { expect, it } from 'vitest'
import { roundtripSpace } from '../test/workflow-roundtrip-fixture'

it('persists stages in operator-defined order', () => {
  const fields = {
    stages: [
      { key: 'review', title: 'Review' },
      { key: 'ready', title: 'Ready' }
    ]
  }
  const space = roundtripSpace(fields)
  expect(space).toMatchObject(fields)
  expect(space.id).toBe('studio')
})

it('retains typed fields and select choices', () => {
  const fields = {
    fields: [
      { key: 'priority', label: 'Priority', type: 'select', required: true, options: [{ value: 'p1', label: 'P1' }] }
    ]
  }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains a curated resource list', () => {
  const fields = { resourceIds: ['84dd2dcc-0fa5-479c-a6a0-0d8146092154'] }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains the preferred node and MCP nodes', () => {
  const fields = { defaultNodeId: 'local', mcpNodeIds: ['local'] }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains the configured workflow list', () => {
  const fields = { workflowIds: ['publish'] }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})
