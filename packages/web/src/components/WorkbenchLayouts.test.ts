import { expect, it } from 'vitest'
import { WorkspaceTabs, type WorkTab } from '../workspace-tabs'

const line = { kind: 'conversation', id: 'line-1' } as const
const terminal = { kind: 'terminal', id: 'pty-1' } as const
const draft: WorkTab = { kind: 'draft', id: 'draft-1', paths: ['/repo'], from: null, target: null }
const parse = (tabs: unknown[], active: string | null = null, page = 'conversations') => WorkspaceTabs.parse({ page, tabs, active })

it('keeps Branch Map on rehydration', () => {
  expect(parse([line], null, 'map').page).toBe('map')
})

it('keeps Nodes on rehydration', () => {
  expect(parse([terminal], 'terminal:pty-1', 'nodes')).toMatchObject({ page: 'nodes', active: 'terminal:pty-1' })
})

it('retains draft projects and node while stripping the retired selection', () => {
  const saved = { ...draft, target: { nodeId: 'bench', agent: 'pi', provider: 'test' } }
  expect(parse([saved]).tabs).toEqual([{ ...draft, target: { nodeId: 'bench', agent: 'pi' } }])
})

it('discards an incomplete draft without resetting valid neighbors', () => {
  expect(parse([line, { kind: 'draft', id: 'lost', paths: 'invalid' }, terminal]).tabs).toEqual([line, terminal])
})
