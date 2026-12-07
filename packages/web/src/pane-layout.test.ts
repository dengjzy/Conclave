import { expect, it } from 'vitest'
import { WorkspaceTabs } from './workspace-tabs'

const line = { kind: 'conversation', id: 'line-1' } as const
const terminal = { kind: 'terminal', id: 'pty-1' } as const
const parse = (tabs: unknown[], active: string | null = null, page = 'conversations') => WorkspaceTabs.parse({ page, tabs, active })

it('drops retired room layouts but preserves free Line and PTY tabs', () => {
  expect(parse([{ kind: 'room', id: 'room-1', panes: ['room'] }, line, terminal], 'room:room-1')).toEqual({ page: 'conversations', tabs: [line, terminal], active: null })
})
