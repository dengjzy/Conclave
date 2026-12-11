import { describe, expect, it } from 'vitest'
import type { Conversation } from '@conclave/protocol'
import { conversationAge, GROUP_LIMIT, groupOf, metaProjects, shownRows } from './ConversationList'
import { dayAndTime } from '../labels'

const base: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: 't', titleLocked: false, agent: 'claude', workspacePath: '/w',
  projectPaths: [], managedWorkspace: true, sessionId: null, createdAt: 0, updatedAt: 0
}

describe('groupOf', () => {
  it('puts a conversation under its primary project, whatever else it reaches, and one without last', () => {
    expect(groupOf({ ...base, projectPaths: ['/code/conclave', '/code/gamma', '/code/beta'] }, 'project')).toEqual({ label: 'conclave', rank: 0 })
    expect(groupOf({ ...base, projectPaths: ['/code/conclave'] }, 'project')).toEqual({ label: 'conclave', rank: 0 })
    expect(groupOf(base, 'project')).toEqual({ label: '无项目', rank: 1 })
  })
})

describe('metaProjects', () => {
  it('leaves the primary project to its heading, naming only the others it reaches', () => {
    expect(metaProjects(['/code/conclave', '/code/alpha', '/code/beta'], true)).toBe('+alpha、beta')
    expect(metaProjects(['/code/conclave'], true)).toBeNull()
    expect(metaProjects([], true)).toBeNull()
    expect(metaProjects(['/code/conclave', '/code/alpha'], false)).toBe('conclave、alpha')
    expect(metaProjects([], false)).toBe('无项目')
  })
})

describe('shownRows', () => {
  const items = Array.from({ length: 9 }, (_, index) => ({ ...base, id: `c${index}` }))

  it("shows a group's first rows, and the open conversation wherever it falls", () => {
    expect(shownRows(items, null).map((each) => each.id)).toEqual(items.slice(0, GROUP_LIMIT).map((each) => each.id))
    expect(shownRows(items, 'c8').map((each) => each.id)).toEqual([...items.slice(0, GROUP_LIMIT).map((each) => each.id), 'c8'])
    expect(shownRows(items.slice(0, 3), 'c1')).toHaveLength(3)
  })

  it('shows a few more rows each time the group is asked for them', () => {
    expect(shownRows(items, null, GROUP_LIMIT + 2).map((each) => each.id)).toEqual(items.slice(0, GROUP_LIMIT + 2).map((each) => each.id))
    expect(shownRows(items, null, GROUP_LIMIT * 2)).toHaveLength(9)
  })
})

describe('conversationAge', () => {
  it('clamps future timestamps to just now and pairs the relative age with the exact timestamp title', () => {
    const at = new Date(2026, 11, 11, 13, 19).getTime()
    expect(conversationAge(at, at - 45_000)).toEqual({ label: '刚刚', title: dayAndTime(at) })
    expect(conversationAge(at, at + 5 * 60_000)).toEqual({ label: '5 分钟前', title: dayAndTime(at) })
  })
})
