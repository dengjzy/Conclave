import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('reads a required named upstream artifact', () => {
  const fields = {
    steps: [
      { kind: 'agent', key: 'write', title: 'Write', outputs: [{ name: 'report', kind: 'report' }], agent: {} },
      {
        kind: 'exec',
        key: 'consume',
        title: 'Read',
        exec: { command: ['review'], inputs: [{ name: 'report', fromStep: 'write', outputName: 'report' }] }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('keeps optional upstream artifacts optional', () => {
  const fields = {
    steps: [
      { kind: 'agent', key: 'make', title: 'Make', outputs: [{ name: 'notes', kind: 'report' }], agent: {} },
      {
        kind: 'agent',
        key: 'read',
        title: 'Read',
        agent: { inputs: [{ name: 'hint', fromStep: 'make', outputName: 'notes', required: false }] }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('preserves gate digest pinning', () => {
  const fields = {
    steps: [
      { kind: 'agent', key: 'write', title: 'Write', outputs: [{ name: 'draft', kind: 'report' }], agent: {} },
      {
        kind: 'gate',
        key: 'ok',
        title: 'Approve',
        gate: { prompt: 'Approve?', pinInputs: [{ name: 'draft', fromStep: 'write', outputName: 'draft' }] }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
