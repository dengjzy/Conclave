import { expect, it } from 'vitest'
import { WorkflowDefinition } from './workflow'

const stage = (key: string, rollback: object = {}) => ({ key, title: key, kind: 'agent', agent: {}, ...rollback })
const parse = (...steps: unknown[]) => WorkflowDefinition.safeParse({ id: 'retry', name: 'Retry', steps }).success
it('requires a bounded number of automatic retries', () => {
  expect(parse(stage('a'), stage('b', { onFailStep: 'a', maxRetries: 1 }))).toBe(true)
  expect(parse(stage('a'), stage('b', { onFailStep: 'a' }))).toBe(false)
})
it('rejects unknown steps and budgets beyond five retries', () => {
  expect(parse(stage('a', { onFailStep: 'missing', maxRetries: 1 }))).toBe(false)
  expect(parse(stage('a', { onFailStep: 'a', maxRetries: 6 }))).toBe(false)
})
it('prevents skipping a gate by redirecting a failed step', () => {
  const gate = { kind: 'gate', key: 'check', title: 'Check', gate: { prompt: 'Approve?' } }
  expect(parse(stage('a', { onFailStep: 'b', maxRetries: 1 }), gate, stage('b'))).toBe(false)
  expect(parse(stage('a'), gate, stage('b', { onFailStep: 'a', maxRetries: 1 }))).toBe(true)
})
