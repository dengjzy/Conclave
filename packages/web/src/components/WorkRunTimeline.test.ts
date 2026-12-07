import { expect, it } from 'vitest'
import { chat, id, node } from '../../test/workbench-fixture'
import type { ProjectHead } from '@conclave/protocol'
import { mapBranches } from '../line-branch-map'

const head: ProjectHead = { path: '/repo', repository: '/repo', branch: 'main', detached: false }
const second = { ...chat, id: id(52) }

it('represents one Line on a main branch', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [head]]]))
  expect(result.branches.map(row => row.branch)).toEqual(['main'])
})

it('does not duplicate Lines when one checkout has extra projects', () => {
  const result = mapBranches([{ ...chat, projectPaths: ['/repo', '/lib'] }], new Map<string, ProjectHead[] | null>([[chat.id, [head, { ...head, path: '/lib', branch: 'side' }]]]))
  expect(result.branches.map(row => row.branch)).toEqual(['main'])
})

it('picks the first Git project after a non-Git folder', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, branch: null }, { ...head, branch: 'side' }]]]))
  expect(result.branches.map(row => row.branch)).toEqual(['side'])
})

it('counts empty project lists off-main', () => {
  const result = mapBranches([{ ...chat, projectPaths: [] }], new Map<string, ProjectHead[] | null>([]))
  expect(result.offMain.map(row => row.id)).toEqual([chat.id])
})

it('does not treat an empty list of Git heads as loading', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, []]]))
  expect(result.loading).toEqual(false)
})

it('reports an unread Git head as loading', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([]))
  expect(result.loading).toEqual(true)
})

it('preserves unavailable Lines on failed head reads', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, null]]))
  expect(result.unavailable.map(row => row.id)).toEqual([chat.id])
})

it('prioritizes offline markers over cached Git heads', () => {
  const result = mapBranches([{ ...chat, nodeOffline: true }], new Map<string, ProjectHead[] | null>([[chat.id, [head]]]))
  expect(result.unavailable.map(row => row.id)).toEqual([chat.id])
})

it('does not invent a branch from a null head', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, branch: null }]]]))
  expect(result.branches).toEqual([])
})

it('uses the checkout path when repository info is absent', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, path: "/worktree", repository: undefined }]]]))
  expect(result.branches.map(row => row.repository)).toEqual(['/worktree'])
})

it('retains the node of a remote Line', () => {
  const result = mapBranches([{ ...chat, nodeId: node.id }], new Map<string, ProjectHead[] | null>([[chat.id, [head]]]))
  expect(result.branches.map(row => row.nodeId)).toEqual([node.id])
})

it('defaults a local Line to local node identity', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [head]]]))
  expect(result.branches.map(row => row.nodeId)).toEqual(['local'])
})

it('retains detached state', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, detached: true }]]]))
  expect(result.branches.map(row => row.detached)).toEqual([true])
})

it('sorts real main before feature work', () => {
  const result = mapBranches([chat, second], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, branch: 'a/feature' }]], [second.id, [head]]]))
  expect(result.branches.map(row => row.branch)).toEqual(['main', 'a/feature'])
})

it('sorts detached main after live feature work', () => {
  const result = mapBranches([chat, second], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, branch: 'feature' }]], [second.id, [{ ...head, detached: true }]]]))
  expect(result.branches.map(row => row.branch)).toEqual(['feature', 'main'])
})

it('separates unrelated repositories sharing branch names', () => {
  const result = mapBranches([chat, second], new Map<string, ProjectHead[] | null>([[chat.id, [head]], [second.id, [{ ...head, repository: '/elsewhere' }]]]))
  expect(result.branches.map(row => row.repository)).toEqual(['/elsewhere', '/repo'])
})

it('keeps both Lines on the same checkout', () => {
  const result = mapBranches([chat, second], new Map<string, ProjectHead[] | null>([[chat.id, [head]], [second.id, [head]]]))
  expect(result.branches[0]?.lines.map(row => row.conversation.id)).toEqual([chat.id, second.id])
})

it('separates disconnected and detached Lines', () => {
  const result = mapBranches([{ ...chat, nodeOffline: true }, second], new Map<string, ProjectHead[] | null>([[chat.id, [head]], [second.id, [{ ...head, detached: true }]]]))
  expect(result.branches.flatMap(group => group.lines.map(row => row.conversation.id))).toEqual([second.id])
})

it('retains the actual worktree path for the merge draft', () => {
  const result = mapBranches([chat], new Map<string, ProjectHead[] | null>([[chat.id, [{ ...head, path: '/checkout' }]]]))
  expect(result.branches[0]?.lines[0]?.head.path).toEqual('/checkout')
})

it('calculates stable keys from branch identities instead of names alone', () => {
  const result = mapBranches([chat, second], new Map<string, ProjectHead[] | null>([[chat.id, [head]], [second.id, [{ ...head, detached: true }]]]))
  expect(new Set(result.branches.map(row => row.key)).size).toEqual(2)
})
