import { expect, it } from 'vitest'
import { roundtripWorkflow } from '../test/workflow-roundtrip-fixture'

it('preserves parallel lane order and identifiers', () => {
  const fields = {
    steps: [
      {
        kind: 'parallel',
        key: 'review',
        title: 'Review',
        lanes: [
          { key: 'legal', title: 'legal', agent: {} },
          { key: 'editor', title: 'editor', agent: {} }
        ]
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('preserves different models on different lanes', () => {
  const fields = {
    steps: [
      {
        kind: 'parallel',
        key: 'review',
        title: 'Review',
        lanes: [
          { key: 'fast', title: 'fast', agent: { model: 'fast' } },
          { key: 'precise', title: 'precise', agent: { model: 'precise' } }
        ]
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})

it('persists peer coordination within a parallel step', () => {
  const fields = {
    peerPolicy: { enabled: true, maxHops: 6 },
    steps: [
      {
        kind: 'parallel',
        key: 'team',
        title: 'Team',
        lanes: [
          { key: 'author', title: 'author', agent: {} },
          { key: 'reviewer', title: 'reviewer', agent: {} }
        ]
      }
    ]
  }
  expect(roundtripWorkflow(fields)).toMatchObject(fields)
})
