import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('retains retry limits on failed attempts', () => {
  const fields = {
    steps: [{ kind: 'exec', key: 'sync', title: 'Sync', maxRetries: 3, exec: { command: ['sync-db'] } }]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains named report outputs', () => {
  const fields = {
    steps: [{ kind: 'agent', key: 'report', title: 'Report', agent: {}, outputs: [{ name: 'draft', kind: 'report' }] }]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains a gate before editing a workspace', () => {
  const fields = {
    steps: [
      { kind: 'gate', key: 'approve', title: 'Approve', gate: { prompt: 'Edit?' } },
      { kind: 'exec', key: 'edit', title: 'Edit', exec: { command: ['editor'], requiresGates: ['approve'] } }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
