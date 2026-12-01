import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('retains workflow description and name', () => {
  const fields = { name: 'Editorial', description: 'Approve a proof.' }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains global workflow visibility', () => {
  const fields = { spaceId: null }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains a peer policy with bounded delivery', () => {
  const fields = { peerPolicy: { enabled: false, maxHops: 8, maxWallClockMs: 10000 } }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains a gate prompt and modification policy', () => {
  const fields = {
    steps: [{ kind: 'gate', key: 'proof', title: 'Proof', gate: { prompt: 'Print?', allowModify: false } }]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
