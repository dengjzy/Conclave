import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { captureProjectAnchor, ProjectAnchorReader, ProjectGitAnchor } from './project-git-anchor'
import * as workspace from './workspace'

let root: string
let repo: string
let topic: string
let start: string
let reader: ProjectAnchorReader
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const head = (dir: string) => git(dir, 'rev-parse', 'HEAD')
function commit(dir: string, file: string) {
  writeFileSync(path.join(dir, file), file + '\n')
  git(dir, 'add', '--', file)
  git(dir, 'commit', '-qm', file)
  return head(dir)
}
function removeTopic() {
  git(repo, 'worktree', 'remove', topic)
  git(repo, 'branch', '-D', 'topic')
  reader.invalidate()
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-git-anchors-')))
  repo = path.join(root, 'repo')
  topic = path.join(root, 'topic')
  git(root, 'init', '-qb', 'main', repo)
  git(repo, 'config', 'user.name', 'Conclave Test')
  git(repo, 'config', 'user.email', 'test@example.com')
  start = commit(repo, 'base')
  git(repo, 'worktree', 'add', '-qb', 'topic', topic)
  reader = new ProjectAnchorReader()
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

it.each(['fast-forward', 'merge', 'cherry-pick', 'rebase', 'squash', 'amend'])('resolves a removed checkout after %s integration', async method => {
  commit(topic, 'first')
  const original = commit(topic, 'second')
  const anchor = ProjectGitAnchor.parse(await captureProjectAnchor(topic, start))
  expect(anchor).toMatchObject({ repositoryPath: repo, isWorktree: true, startCommit: start, anchorCommit: original })
  expect(anchor.anchorPatchId).toMatch(/^[a-f0-9]+$/)
  expect(anchor.rangePatchId).toMatch(/^[a-f0-9]+$/)
  expect(anchor.rangePatchId).not.toBe(anchor.anchorPatchId)

  let expected = original
  if (method !== 'fast-forward' && method !== 'amend') commit(repo, 'unrelated')
  switch (method) {
    case 'fast-forward': git(repo, 'merge', '--ff-only', 'topic'); break
    case 'merge': git(repo, 'merge', '--no-ff', 'topic', '-m', 'merge topic'); break
    case 'cherry-pick': git(repo, 'cherry-pick', original); expected = head(repo); break
    case 'rebase':
      git(topic, 'rebase', 'main')
      git(repo, 'merge', '--ff-only', 'topic')
      expected = head(repo)
      break
    case 'squash':
      git(repo, 'merge', '--squash', 'topic')
      git(repo, 'commit', '-qm', 'squashed topic')
      expected = head(repo)
      break
    case 'amend':
      git(topic, 'commit', '--amend', '-qm', 'amended message')
      git(repo, 'merge', '--ff-only', 'topic')
      expected = head(repo)
      break
  }
  expect(await reader.read(topic, anchor)).toMatchObject({ resolvedCommit: head(topic), anchorSource: 'worktree', checkoutExists: true })
  removeTopic()
  const direct = method === 'merge' || method === 'fast-forward'
  if (!direct) expect(expected).not.toBe(original)
  // A Conclave checkpoint may keep the original object alive after its branch disappears.
  git(repo, 'update-ref', 'refs/conclave/checkpoints/old', original)
  expect(await reader.read(topic, anchor)).toMatchObject({
    path: topic, repository: repo, checkoutExists: false, isWorktree: true, branch: null,
    anchorCommit: original, resolvedCommit: expected, anchorSource: direct ? 'anchor' : 'patch'
  })
})

it('keeps a Line created before the first commit outside the graph after another Line commits', async () => {
  const empty = path.join(root, 'unborn')
  git(root, 'init', '-qb', 'main', empty)
  git(empty, 'config', 'user.name', 'Conclave Test')
  git(empty, 'config', 'user.email', 'test@example.com')
  const record = ProjectGitAnchor.parse(await captureProjectAnchor(empty))
  expect(record.startCommit).toBeUndefined()
  expect(record.anchorCommit).toBeUndefined()
  const first = commit(empty, 'first')
  const anchored = await reader.read(empty, record)
  expect(anchored).toMatchObject({ branch: 'main', headCommit: first, anchorSource: 'outside' })
  expect(anchored.resolvedCommit).toBeUndefined()
  const legacy = await reader.read(empty)
  expect(legacy.anchorSource).toBeUndefined()
  expect(legacy.branch).toBe('main')
})

it('falls back to a recorded merge or a visible starting commit and otherwise stays outside the graph', async () => {
  const original = commit(topic, 'discarded')
  const anchor = ProjectGitAnchor.parse(await captureProjectAnchor(topic, start))
  removeTopic()
  const manual = commit(repo, 'manual')
  expect(await reader.read(topic, { ...anchor, mergedCommit: manual })).toMatchObject({ resolvedCommit: manual, anchorSource: 'merged' })
  expect(await reader.read(topic, anchor)).toMatchObject({ resolvedCommit: start, anchorSource: 'start' })
  const outside = await reader.read(topic, { ...anchor, startCommit: original })
  expect(outside.anchorSource).toBe('outside')
  expect(outside.resolvedCommit).toBeUndefined()
})

it('keeps the original repository when a different checkout occupies the old worktree path', async () => {
  const original = commit(topic, 'topic-file')
  const anchor = ProjectGitAnchor.parse(await captureProjectAnchor(topic, start))
  git(repo, 'merge', '--ff-only', 'topic')
  removeTopic()
  git(root, 'init', '-qb', 'replacement', topic)
  writeFileSync(path.join(topic, 'unrelated'), 'unrelated')
  const gone = await reader.read(topic, anchor)
  expect(gone).toMatchObject({ checkoutExists: false, branch: null, repository: repo, resolvedCommit: original })
  expect(gone.changes).toBeUndefined()
  expect(await reader.graphDirectory(topic, anchor)).toBe(repo)
  expect(await captureProjectAnchor(topic, start, anchor)).toBeUndefined()
})

it('keeps shared directory Lines on individual anchors and resolves nested project paths', async () => {
  const nested = path.join(repo, 'project')
  mkdirSync(nested)
  const early = ProjectGitAnchor.parse(await captureProjectAnchor(nested))
  const latest = commit(repo, 'next')
  const late = ProjectGitAnchor.parse(await captureProjectAnchor(nested, undefined, early))
  expect(late).toMatchObject({ repositoryPath: repo, isWorktree: false, startCommit: start, anchorCommit: latest })
  const statuses = vi.spyOn(workspace, 'projectHead')
  const mainTrees = vi.spyOn(workspace, 'mainWorktree')
  const heads = await Promise.all([early, late].map(anchor => reader.read(nested, anchor)))
  expect(heads.map(h => [h.headCommit, h.resolvedCommit, h.anchorSource])).toEqual([[latest, start, 'anchor'], [latest, latest, 'anchor']])
  expect(heads[0]?.checkoutPath).toBe(repo)
  expect(await reader.graphDirectory(nested, early)).toBe(nested)
  expect(statuses).toHaveBeenCalledTimes(1)
  expect(mainTrees).toHaveBeenCalledTimes(1)
  expect(await reader.read(nested, undefined, start)).toMatchObject({ resolvedCommit: start, anchorSource: 'start' })
  expect((await reader.read(nested)).anchorSource).toBeUndefined()
})
