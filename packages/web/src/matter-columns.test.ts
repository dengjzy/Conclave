import { expect, it } from 'vitest'
import { WorkspaceTabs } from './workspace-tabs'

const line = { kind: 'conversation', id: 'line-1' } as const
const parse = (tabs: unknown[], active: string | null = null, page = 'conversations') => WorkspaceTabs.parse({ page, tabs, active })

it('opens Lines for a saved overview page', () => {
  expect(parse([line], 'conversation:line-1', 'overview')).toEqual({ page: 'conversations', tabs: [line], active: 'conversation:line-1' })
})

it('opens Lines for a saved matters page', () => {
  expect(parse([line], 'conversation:line-1', 'matters')).toEqual({ page: 'conversations', tabs: [line], active: 'conversation:line-1' })
})

it('opens Lines for a saved delivery page', () => {
  expect(parse([line], 'conversation:line-1', 'delivery')).toEqual({ page: 'conversations', tabs: [line], active: 'conversation:line-1' })
})

it('opens Lines for a saved assembly page', () => {
  expect(parse([line], 'conversation:line-1', 'assembly')).toEqual({ page: 'conversations', tabs: [line], active: 'conversation:line-1' })
})

it('opens Lines for a saved workbench page', () => {
  expect(parse([line], 'conversation:line-1', 'workbench')).toEqual({ page: 'conversations', tabs: [line], active: 'conversation:line-1' })
})
