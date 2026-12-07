import { expect, it } from 'vitest'
import type { ProjectHead } from '@conclave/protocol'
import { chat, id, render, seedSpace, wire } from '../../test/workbench-fixture'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { setSection, useCore } from '../core-store'
import { mapBranches, openMergeDraft } from '../line-branch-map'
import { LineBranchMap } from './LineBranchMap'

const head: ProjectHead = { path: '/repo', repository: '/repo', branch: 'feature/a', detached: false }

it('groups linked worktrees by repository, branch and node; highlights main first', () => {
  const linked = { ...chat, id: id(11), projectPaths: ['/worktree'] }
  const remote = { ...chat, id: id(12), nodeId: 'other' }
  const main = { ...chat, id: id(13) }
  const reads = new Map([[chat.id, [head]], [linked.id, [{ ...head, path: '/worktree' }]], [remote.id, [head]], [main.id, [{ ...head, branch: 'main' }]]])
  const { branches } = mapBranches([chat, linked, remote, main], reads)
  expect(branches.map(group => [group.branch, group.nodeId, group.lines.length])).toEqual([
    ['main', 'local', 1], ['feature/a', 'local', 2], ['feature/a', 'other', 1]
  ])
})

it('puts non-Git folders and no-project Lines off-main, not unresolved reads', () => {
  const folder = { ...chat, id: id(11) }
  const scratch = { ...chat, id: id(12), projectPaths: [] }
  const failed = { ...chat, id: id(13) }
  const reads = new Map([[folder.id, [{ ...head, branch: null }]], [failed.id, null]])
  const sections = mapBranches([chat, folder, scratch, failed], reads)
  expect(sections.branches).toEqual([])
  expect(sections.offMain).toEqual([folder, scratch])
  expect(sections.unavailable).toEqual([failed])
  expect(sections.loading).toBe(true)
})

it('renders an off-main Line but not an archived or other-space Line', () => {
  seedSpace()
  useCore.setState({ conversations: {
    [chat.id]: { ...chat, projectPaths: [] },
    [id(11)]: { ...chat, id: id(11), title: 'Private Line', projectPaths: [], spaceId: 'private' },
    [id(12)]: { ...chat, id: id(12), title: 'Archived Line', projectPaths: [], archivedAt: 2 }
  } })
  const html = render(LineBranchMap, {})
  expect(html).toContain('Off-main · Discussion &amp; research')
  expect(html).toContain(chat.title)
  expect(html).not.toMatch(/Private Line|Archived Line|Merge draft|<canvas/)
})

it('opens the Line and appends an editable check without sending or merging', () => {
  seedSpace()
  const client = wire()
  saveComposerDraft(chat.id, { ...EMPTY_DRAFT, text: 'Keep my draft' })
  setSection('map')
  openMergeDraft(chat, 'feature/a', '/worktree')
  expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: chat.id })
  expect(composerDraft(chat.id).text).toMatch(/^Keep my draft\n\nCheck whether feature\/a in \/worktree/)
  expect(composerDraft(chat.id).text).toContain('do not edit files, merge, or push')
  expect(client.sent).toEqual([])
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})
