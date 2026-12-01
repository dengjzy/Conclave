import { expect, it } from 'vitest'
import { WorkflowDefinition } from './workflow'

const step = (key: string, from?: string) => ({
  key, kind: 'agent', title: key, agent: { inputs: from ? [{ name: 'body', fromStep: from }] : [] }
})
const parse = (...steps: unknown[]) => WorkflowDefinition.safeParse({ id: 'dep', name: 'Dependency', steps }).success

it('accepts a producer before a consumer', () => {
  expect(parse(step('draft'), step('edit','draft'))).toBe(true)
  expect(parse(step('a'),step('b','a'),step('c','b'))).toBe(true)
})
it('rejects forward and self references', () => {
  expect(parse(step('a','b'), step('b'))).toBe(false)
  expect(parse(step('a','a'))).toBe(false)
})
it('rejects a missing step even if another step is present', () => {
  expect(parse(step('a'),step('b','missing'))).toBe(false)
  expect(parse(step('a','missing'))).toBe(false)
})
it('prevents ambiguous producer keys', () => {
  expect(parse(step('x'),step('x'),step('y','x'))).toBe(false)
  expect(parse(step('x'),step('y'),step('z','x'))).toBe(true)
})
