import { expect, it } from 'vitest'
import { WorkspaceTabs, type WorkTab } from '../workspace-tabs'

const line = { kind: 'conversation', id: 'line-1' } as const
const terminal = { kind: 'terminal', id: 'pty-1' } as const
const draft: WorkTab = { kind: 'draft', id: 'draft-1', paths: ['/repo'], from: null, target: null }
const parse = (tabs: unknown[], active: string | null = null, page = 'conversations') => WorkspaceTabs.parse({ page, tabs, active })

it('keeps the active free draft while discarding retired tabs', () => {
  expect(parse([{ kind: 'matter', id: 'old' }, { ...line, label: 'Room member' }, draft, terminal], 'draft:draft-1', 'map')).toEqual({ page: 'map', tabs: [draft, terminal], active: 'draft:draft-1' })
})
