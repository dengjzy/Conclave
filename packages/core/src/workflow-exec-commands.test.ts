import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('round-trips explicit argument boundaries', () => {
  const fields = {
    steps: [{ kind: 'exec', key: 'run', title: 'Run', exec: { command: ['tool', 'arg with spaces', '--', 'input'] } }]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('round-trips a capability call with structured parameters', () => {
  const fields = {
    steps: [{ kind: 'exec', key: 'run', title: 'Run', exec: { capabilityId: 'db.sync', params: { dryRun: true } } }]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
