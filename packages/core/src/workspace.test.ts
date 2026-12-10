import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitTopLevel, normalizeRepoPath, prepareConversationWorktrees, projectHead } from './workspace'

describe('normalizeRepoPath', () => {
  it('expands ~ and rejects relative paths', () => {
    expect(normalizeRepoPath('~/code/app')).toBe(path.join(os.homedir(), 'code/app'))
    expect(() => normalizeRepoPath('code/app')).toThrow(/absolute/)
  })
})

describe('projectHead', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  const tempDir = () => {
    const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'conclave-head-'))
    dirs.push(dir)
    return dir
  }
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()

  it('reads the branch, even before the first commit, and a detached commit', async () => {
    const dir = tempDir()
    git(dir, 'init', '-q', '-b', 'main')
    expect(await projectHead(dir)).toMatchObject({ branch: 'main', detached: false, upstream: null, changes: 0 })
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'init')
    git(dir, 'checkout', '-q', '-b', 'feature/login')
    expect(await projectHead(dir)).toMatchObject({ branch: 'feature/login', detached: false })
    git(dir, 'checkout', '-q', '--detach')
    expect(await projectHead(dir)).toMatchObject({ branch: git(dir, 'rev-parse', 'HEAD').slice(0, 7), detached: true })
  })

  it('counts uncommitted changes, untracked files included, and commits against the upstream', async () => {
    const remote = tempDir()
    git(remote, 'init', '-q', '--bare', '-b', 'main')
    const dir = tempDir()
    git(dir, 'init', '-q', '-b', 'main')
    writeFileSync(path.join(dir, 'a.txt'), 'a')
    git(dir, 'add', 'a.txt')
    git(dir, 'commit', '-q', '-m', 'a')
    git(dir, 'remote', 'add', 'origin', remote)
    git(dir, 'push', '-q', '-u', 'origin', 'main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'local')
    writeFileSync(path.join(dir, 'a.txt'), 'changed')
    writeFileSync(path.join(dir, 'new.txt'), 'new')
    expect(await projectHead(dir)).toEqual({ branch: 'main', headCommit: git(dir, 'rev-parse', 'HEAD'), detached: false, upstream: 'origin/main', ahead: 1, behind: 0, changes: 2 })
  })

  it('has no branch outside a git repo', async () => {
    expect(await projectHead(tempDir())).toMatchObject({ branch: null, detached: false })
  })
})

describe('conversation and workflow worktrees', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  const tempDir = () => {
    const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'conclave-workspace-'))
    dirs.push(dir)
    return dir
  }
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
  const repo = () => {
    const dir = tempDir()
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'init')
    return dir
  }
  const id = '76b8c0de-0000-4000-8000-000000000000'
  const branch = 'conclave/76b8c0de'

  it('resolves the containing repository from a nested working directory', async () => {
    const source = repo()
    const nested = path.join(source, 'src')
    mkdirSync(nested)
    expect(await gitTopLevel(nested)).toBe(source)
    expect(await gitTopLevel(source)).toBe(source)
    expect(await gitTopLevel(tempDir())).toBeNull()
  })

  it('allocates each checkout under its run step and leaves the source branch alone', async () => {
    const source = repo()
    const root = tempDir()
    const [made] = await prepareConversationWorktrees(id, [source], root)
    expect(made).toEqual({ topLevel: source, dir: path.join(root, id.slice(0,8), path.basename(source)), created: true })
    expect(git(made!.dir, 'branch', '--show-current')).toBe(branch)
    expect(git(source, 'branch', '--show-current')).toBe('main')
  })

  it('reuses a prepared checkout without discarding uncommitted work', async () => {
    const source = repo()
    const root = tempDir()
    const [made] = await prepareConversationWorktrees(id, [source], root)
    writeFileSync(path.join(made!.dir, 'draft'), 'change')
    const [again] = await prepareConversationWorktrees(id, [source], root)
    expect(again).toMatchObject({ dir: made!.dir, created: false })
    expect(git(again!.dir, 'status', '--porcelain')).toContain('draft')
    expect(git(source, 'status', '--porcelain')).toBe('')
  })

  it('restores an absent directory on its recorded branch', async () => {
    const source = repo()
    const root = tempDir()
    const [made] = await prepareConversationWorktrees(id, [source], root)
    git(made!.dir, 'commit', '--allow-empty', '-m', 'kept')
    rmSync(made!.dir, { recursive: true, force: true })
    const [again] = await prepareConversationWorktrees(id, [source], root)
    expect(again!.dir).toBe(made!.dir)
    expect(again!.created).toBe(true)
    expect(git(again!.dir, 'log', '-1', '--format=%s')).toBe('kept')
  })

  it('applies the selected primary commit only to the first repository', async () => {
    const first = repo()
    const second = repo()
    const previous = git(first, 'rev-parse', 'HEAD')
    git(first, 'commit', '--allow-empty', '-m', 'first-current')
    git(second, 'commit', '--allow-empty', '-m', 'second-current')
    const trees = await prepareConversationWorktrees(id, [first, second], tempDir(), previous)
    expect(trees.map(tree => tree.topLevel)).toEqual([first, second])
    expect(git(trees[0]!.dir, 'rev-parse', 'HEAD')).toBe(previous)
    expect(git(trees[1]!.dir, 'rev-parse', 'HEAD')).toBe(git(second, 'rev-parse', 'HEAD'))
  })

  it('keeps uncommitted source edits outside a new worktree', async () => {
    const source = repo()
    writeFileSync(path.join(source, 'notes'), 'uncommitted')
    const [made] = await prepareConversationWorktrees(id, [source], tempDir())
    expect(existsSync(path.join(made!.dir, 'notes'))).toBe(false)
    expect(existsSync(path.join(source, 'notes'))).toBe(true)
    expect(git(made!.dir, 'status', '--porcelain')).toBe('')
  })

  it('rejects two paths within the same repository before allocating any checkout', async () => {
    const source = repo()
    const sub = path.join(source, 'part')
    const root = tempDir()
    mkdirSync(sub)
    await expect(prepareConversationWorktrees(id, [source, sub], root)).rejects.toMatchObject({ reason: 'repo-duplicate' })
    expect(git(source, 'branch', '--list', branch)).toBe('')
    expect(existsSync(path.join(root, id.slice(0,8)))).toBe(false)
  })

  it('rejects a non-git writeable resource before touching the other repos', async () => {
    const source = repo()
    const root = tempDir()
    await expect(prepareConversationWorktrees(id, [source, tempDir()], root)).rejects.toMatchObject({ reason: 'worktree-not-git' })
    expect(git(source, 'worktree', 'list', '--porcelain').split('worktree ').length).toBe(2)
    expect(git(source, 'branch', '--list', branch)).toBe('')
  })

  it('rejects an unknown revision without replacing the source working directory', async () => {
    const source = repo()
    const head = git(source, 'rev-parse', 'HEAD')
    await expect(prepareConversationWorktrees(id, [source], tempDir(), 'missing-ref')).rejects.toMatchObject({ reason: 'worktree-failed' })
    expect(git(source, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(source, 'branch', '--show-current')).toBe('main')
  })

  it('preserves a locked worktree registration when its files are missing', async () => {
    const source = repo()
    const root = tempDir()
    const [made] = await prepareConversationWorktrees(id, [source], root)
    git(source, 'worktree', 'lock', made!.dir)
    rmSync(made!.dir, { recursive: true, force: true })
    await expect(prepareConversationWorktrees(id, [source], root)).rejects.toMatchObject({ reason: 'worktree-failed' })
    expect(git(source, 'worktree', 'list', '--porcelain')).toContain('locked')
    expect(git(source, 'branch', '--list', branch)).toContain(branch)
  })

  it('gives same-name repositories unique folders in selection order', async () => {
    const sources = [tempDir(), tempDir()].map(parent => {
      const project = path.join(parent, 'app')
      git(parent, 'init', '-q', '-b', 'main', project)
      git(project, 'commit', '--allow-empty', '-m', 'init')
      return project
    })
    const trees = await prepareConversationWorktrees(id, sources, tempDir())
    expect(trees.map(tree => path.basename(tree.dir))).toEqual(['app','app-2'])
    expect(trees.map(tree => tree.topLevel)).toEqual(sources)
    expect(trees.map(tree => git(tree.dir, 'branch', '--show-current'))).toEqual([branch, branch])
  })

  it('checks out an existing run branch at its retained commit when the previous checkout was removed', async () => {
    const source = repo()
    git(source, 'checkout', '-qb', branch)
    git(source, 'commit', '--allow-empty', '-m', 'previous run')
    const retained = git(source, 'rev-parse', 'HEAD')
    git(source, 'checkout', '-q', 'main')
    const [tree] = await prepareConversationWorktrees(id, [source], tempDir())
    expect(tree?.created).toBe(true)
    expect(git(tree!.dir, 'rev-parse', 'HEAD')).toBe(retained)
    expect(git(tree!.dir, 'branch', '--show-current')).toBe(branch)
    expect(git(source, 'branch', '--show-current')).toBe('main')
  })

  it('refuses a destination that aliases the main working directory', async () => {
    const source = repo()
    const root = tempDir()
    const parent = path.join(root, id.slice(0, 8))
    const dir = path.join(parent, path.basename(source))
    mkdirSync(parent)
    symlinkSync(source, dir, process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(path.join(source, 'notes'), 'uncommitted user work')
    const status = git(source, 'status', '--porcelain=v2', '--branch')
    await expect(prepareConversationWorktrees(id, [source], root)).rejects.toMatchObject({
      reason: 'worktree-failed', message: expect.stringContaining('not a linked worktree')
    })
    expect(realpathSync(dir)).toBe(source)
    expect(git(source, 'status', '--porcelain=v2', '--branch')).toBe(status)
    expect(readdirSync(parent)).toEqual([path.basename(source)])
  })

  it('keeps a newly created checkout when a later repository cannot be isolated', async () => {
    const source = repo()
    const other = repo()
    const root = tempDir()
    git(other, 'checkout', '-qb', branch)
    await expect(prepareConversationWorktrees(id, [source, other], root)).rejects.toMatchObject({ reason: 'worktree-failed' })
    const parent = path.join(root, id.slice(0, 8))
    expect(readdirSync(parent)).toEqual([path.basename(source)])
    const dir = path.join(parent, path.basename(source))
    expect(git(source, 'worktree', 'list', '--porcelain')).toContain(dir)
    expect(git(dir, 'branch', '--show-current')).toBe(branch)
  })

  it('preserves a prior checkout during a failed multi-project retry', async () => {
    const source = repo()
    const other = repo()
    const root = tempDir()
    const [kept] = await prepareConversationWorktrees(id, [source], root)
    writeFileSync(path.join(kept!.dir, 'draft'), 'work in progress')
    git(other, 'checkout', '-qb', branch)
    await expect(prepareConversationWorktrees(id, [source, other], root)).rejects.toMatchObject({reason:'worktree-failed'})
    expect(git(kept!.dir, 'status', '--porcelain')).toContain('draft')
    expect(existsSync(path.join(root,id.slice(0,8),path.basename(other)))).toBe(false)
    expect(git(other, 'branch', '--show-current')).toBe(branch)
    expect(git(source, 'worktree', 'list', '--porcelain')).toContain(kept!.dir)
  })

})
