import { expect, it } from 'vitest'
import { WorkspaceTabs, type WorkTab } from '../workspace-tabs'

const line = { kind: 'conversation', id: 'line-1' } as const
const terminal = { kind: 'terminal', id: 'pty-1' } as const
const draft: WorkTab = { kind: 'draft', id: 'draft-1', paths: ['/repo'], from: null, target: null }
const parse = (tabs: unknown[], active: string | null = null, page = 'conversations') => WorkspaceTabs.parse({ page, tabs, active })

it('drops matter-owned legacy conversations even when their ID is valid', () => {
  expect(parse([{ ...line, matterId: 'old-matter' }, terminal], 'conversation:line-1')).toMatchObject({ tabs: [terminal], active: null })
})

it('drops a draft with an embedded launch recipe', () => {
  expect(parse([{ ...draft, matter: { recipe: { id: 'legacy' } } }, line], 'conversation:line-1')).toMatchObject({ tabs: [line], active: 'conversation:line-1' })
})

it('does not treat old view data on the layout as a live setting', () => {
  expect(WorkspaceTabs.parse({ page: 'nodes', tabs: [], active: null, savedView: { id: 'old' } })).toEqual({ page: 'nodes', tabs: [], active: null })
})
