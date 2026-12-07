import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { originDefault, resolveStart } from './worktree-start'

describe('worktree start revisions', () => {
  let root: string
  let remote: string
  let clone: string
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
  const commit = (dir: string, message: string) => {
    git(dir, 'commit', '-q', '--allow-empty', '-m', message)
    return git(dir, 'rev-parse', 'HEAD')
  }
  // Someone else pushes to origin after the clone was made.
  let pushes = 0
  const pushFromElsewhere = (branch: string, message: string) => {
    const other = path.join(root, `other-${++pushes}`)
    git(root, 'clone', '-q', remote, other)
    const known = git(other, 'branch', '-r', '--list', `origin/${branch}`)
    git(other, 'checkout', '-q', '-B', branch, known ? `origin/${branch}` : 'HEAD')
    const sha = commit(other, message)
    git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`)
    return sha
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'conclave-start-'))
    remote = path.join(root, 'remote.git')
    git(root, 'init', '-q', '--bare', '-b', 'main', remote)
    const seed = path.join(root, 'seed')
    git(root, 'init', '-q', '-b', 'main', seed)
    commit(seed, 'init')
    git(seed, 'push', '-q', remote, 'main')
    clone = path.join(root, 'clone')
    git(root, 'clone', '-q', remote, clone)
    // The user works on a branch of their own, which is not where a task should start.
    git(clone, 'checkout', '-q', '-b', 'feature/login')
    commit(clone, 'local work')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('starts from origin\'s default branch, brought up to date first', async () => {
    const latest = pushFromElsewhere('main', 'pushed later')
    expect(git(clone, 'rev-parse', 'origin/main')).not.toBe(latest)
    expect(await resolveStart(clone, 'refs/remotes/origin/main')).toBe(latest)
    expect(git(clone, 'branch', '--show-current')).toBe('feature/login')
  })

  it('looks for origin/HEAD, then origin/main, then origin/master', async () => {
    expect(await originDefault(clone)).toBe('refs/remotes/origin/main')
    git(clone, 'remote', 'set-head', 'origin', '--delete')
    expect(await originDefault(clone)).toBe('refs/remotes/origin/main')
    git(clone, 'update-ref', 'refs/remotes/origin/master', 'origin/main')
    git(clone, 'update-ref', '-d', 'refs/remotes/origin/main')
    expect(await originDefault(clone)).toBe('refs/remotes/origin/master')
    git(clone, 'update-ref', 'refs/remotes/origin/develop', 'origin/master')
    git(clone, 'remote', 'set-head', 'origin', 'develop')
    expect(await originDefault(clone)).toBe('refs/remotes/origin/develop')
  })

  it('starts from what the repo has checked out when there is no origin', async () => {
    const local = path.join(root, 'local')
    git(root, 'init', '-q', '-b', 'trunk', local)
    const head = commit(local, 'only')
    expect(await resolveStart(local, 'HEAD')).toBe(head)
    expect(await originDefault(local)).toBeNull()
  })

  it('uses the copy of origin it has when fetching fails', async () => {
    const known = git(clone, 'rev-parse', 'origin/main')
    git(clone, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'))
    expect(await resolveStart(clone, 'refs/remotes/origin/main')).toBe(known)
  })

  it('resolves a selected revision from what is checked out, a local branch, or a remote one fetched first', async () => {
    expect(await resolveStart(clone, 'HEAD')).toBe(git(clone, 'rev-parse', 'HEAD'))
    git(clone, 'branch', 'release/2.4', 'origin/main')
    expect(await resolveStart(clone, 'refs/heads/release/2.4')).toBe(git(clone, 'rev-parse', 'release/2.4'))
    pushFromElsewhere('hotfix', 'first')
    git(clone, 'fetch', '-q', 'origin')
    const latest = pushFromElsewhere('hotfix', 'second')
    expect(await resolveStart(clone, 'refs/remotes/origin/hotfix')).toBe(latest)
  })

  it('refuses a picked branch the repo does not have, without asking the network', async () => {
    git(clone, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'))
    await expect(resolveStart(clone, 'refs/remotes/origin/nope')).rejects.toMatchObject({ reason: 'start-not-found' })
    await expect(resolveStart(clone, 'refs/heads/nope')).rejects.toMatchObject({ reason: 'start-not-found' })
  })

  it('can start from the commit of a detached checkout', async () => {
    const head = git(clone, 'rev-parse', 'HEAD')
    git(clone, 'checkout', '--detach', '-q')
    expect(await resolveStart(clone, 'HEAD')).toBe(head)
    expect(git(clone, 'branch', '--show-current')).toBe('')
  })

  it('fetches only the chosen remote ref and leaves local branches untouched', async () => {
    const original = git(clone, 'rev-parse', 'origin/main')
    pushFromElsewhere('hotfix', 'first')
    git(clone, 'fetch', '-q', 'origin')
    const head = git(clone, 'rev-parse', 'HEAD')
    const latest = pushFromElsewhere('hotfix', 'second')
    pushFromElsewhere('main', 'remote change')
    expect(await resolveStart(clone, 'refs/remotes/origin/hotfix')).toBe(latest)
    expect(git(clone, 'rev-parse', 'origin/hotfix')).toBe(latest)
    expect(git(clone, 'rev-parse', 'origin/main')).toBe(original)
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(clone, 'branch', '--show-current')).toBe('feature/login')
  })
})
