import { expect, it } from 'vitest'
import { WorkflowStepSpec, PeerPolicy, WorkflowDefinition } from './workflow'

const lane = (key: string) => ({ key, title: key, agent: {} })
const parallel = (keys: string[]) => WorkflowStepSpec.safeParse({ kind: 'parallel', key: 'team', title: 'Team', lanes: keys.map(lane) })

it('addresses each parallel participant by a unique lane within the step', () => {
  expect(parallel(['qa', 'dev']).success).toBe(true)
  expect(parallel(['qa', 'qa']).success).toBe(false)
  expect(parallel(['qa']).success).toBe(false)
  expect(parallel([]).success).toBe(false)
  expect(parallel(['a','b','c','d','e','f','g']).success).toBe(false)
  expect(parallel(['a!', 'dev']).success).toBe(false)
})

it('bounds the total peer exchange and keeps messaging opt-in', () => {
  expect(PeerPolicy.parse({})).toEqual({ enabled: false, maxHops: 12, maxWallClockMs: 1800000 })
  expect(PeerPolicy.safeParse({ enabled: true, maxHops: 1 }).success).toBe(true)
  expect(PeerPolicy.safeParse({ maxHops: 0 }).success).toBe(false)
  expect(PeerPolicy.safeParse({ maxHops: 51 }).success).toBe(false)
  expect(PeerPolicy.safeParse({ maxWallClockMs: 0 }).success).toBe(false)
})

it('binds later inputs to an existing lane of an earlier step', () => {
  const producer = { key: 'team', kind: 'parallel', title: 'Team', lanes: [lane('dev'), lane('qa')] }
  const inputs = (fromStep: string, fromLane: string) => WorkflowDefinition.safeParse({
    id: 'pipeline', name: 'Pipeline', steps: [producer, { key: 'publish', title: 'Publish', kind: 'agent',
      agent: { inputs: [{ name: 'report', fromStep, fromLane }] } }]
  })
  expect(inputs('team', 'qa').success).toBe(true)
  expect(inputs('team', 'dev').success).toBe(true)
  expect(inputs('team', 'docs').success).toBe(false)
  expect(inputs('publish', 'qa').success).toBe(false)
  expect(inputs('other', 'dev').success).toBe(false)
})
