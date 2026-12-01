import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('persists lease acquisition on an execution step', () => {
  const fields = {
    steps: [
      { kind: 'exec', key: 'build', title: 'Build', exec: { nodeId: 'rig', command: ['make'], requiresLease: true } }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('retains an explicit working directory resource', () => {
  const fields = {
    steps: [
      {
        kind: 'exec',
        key: 'list',
        title: 'List',
        exec: { command: ['ls'], cwdResourceId: '84dd2dcc-0fa5-479c-a6a0-0d8146092154' }
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
