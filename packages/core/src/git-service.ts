import path from 'node:path'
import type { AgentKind, GitTarget, GitAction, GitResult, GitStatus, GitHistory, GitDetail, GitComparison, GitOutgoing, FileDiff } from '@conclave/protocol'
import { checkGitOperation } from '@conclave/protocol'
import type { ConversationService } from './conversation-service'
import { git, gitOrNull } from './git-changes'
import { projectHead } from './workspace'
import { commitAll } from './project-commit'
import { Rejection } from './rejection'
import { checkoutKey, commitRef, committedDiff, conflictFiles, filesBetween, gitOperation, logCommits, repositoryKey, writeGit } from './git-repository'
import { abortOperation, continueOperation, parseTrack, rebasing, updateBranch } from './git-update'
import { outgoingCommits, pushBranch, trackBranch } from './git-push'
import type { GitFavoriteStore } from './git-favorite-store'

// A remote the repository has, never one that reads as an option.
const remoteIn = (status: GitStatus) => (remote: string) => {
  if (!status.remotes.includes(remote) || remote.startsWith('-')) throw new Rejection('git-no-remote', '请选择已配置的 remote。')
  return remote
}

const validBranchName = (dir: string) => async (name: string) => {
  if (name.startsWith('-') || !await writeGit(dir, ['check-ref-format', '--branch', name]).then((output) => output === name, () => false)) throw new Rejection('invalid-branch-name')
}

export class GitService {
  private readonly locked = new Set<string>()
  constructor(private readonly bindings: { branches(): { repo: string; branch: string }[]; inUse(path: string): boolean }, private readonly conversations: Pick<ConversationService, 'get' | 'listAll' | 'recordGitChange' | 'graphDirectory' | 'settleGitCheckpoints' | 'invalidateGitCheckout' | 'isGitPending'>, private readonly favorites: GitFavoriteStore, private readonly changed: () => void = () => {}) {}

  private directory(target: GitTarget): string {
    if (target.kind !== 'conversation') throw new Rejection('task-retired')
    const conversation = this.conversations.get(target.id)
    if (!conversation.projectPaths.includes(target.project)) throw new Rejection('repo-not-found')
    return target.project
  }

  private graphDirectory(target: GitTarget): Promise<string> {
    return this.conversations.graphDirectory(target.id, this.directory(target))
  }

  private async checkoutDirectory(target: GitTarget): Promise<string> {
    const dir = await this.conversations.graphDirectory(target.id, this.directory(target), true)
    if (dir !== target.project) throw new Rejection('repo-not-git')
    return dir
  }

  // Who writes a message for a target's changes, and where they are: its own agent, in its folder.
  async writer(target: GitTarget): Promise<{ agent: AgentKind; dir: string }> {
    const dir = await this.checkoutDirectory(target)
    const agent = this.conversations.get(target.id).agent
    if (!agent) throw new Rejection('missing-agent')
    return { agent, dir }
  }

  async guardAgent(dirs: readonly string[]): Promise<void> {
    for (const dir of dirs) {
      const key = await repositoryKey(dir)
      if (key && this.locked.has(key)) throw new Rejection('git-busy', 'Git 操作进行中，请完成后再发送消息。')
    }
  }

  // Holds the repositories' lock for run, and refuses while an agent works in one of those checkouts.
  async withRepositories<T>(dirs: readonly string[], run: () => Promise<T>): Promise<T> {
    return this.locking(dirs, async () => {
      for (const dir of dirs) if (await this.busy(dir)) throw new Rejection('chat-busy')
      await this.conversations.settleGitCheckpoints(dirs)
      return run()
    })
  }

  // The lock alone: removing a worktree no agent uses leaves an agent at work in another checkout of
  // the same repository be, so that agent is no reason to wait.
  async withRepositoryLock<T>(dirs: readonly string[], run: () => Promise<T>): Promise<T> {
    return this.locking(dirs, async () => {
      await this.conversations.settleGitCheckpoints(dirs)
      return run()
    })
  }

  private async locking<T>(dirs: readonly string[], run: () => Promise<T>): Promise<T> {
    const keys = [...new Set((await Promise.all(dirs.map(repositoryKey))).filter((key): key is string => key !== null))]
    if (keys.some((key) => this.locked.has(key))) throw new Rejection('git-busy', '这个仓库已有 Git 操作进行中。')
    keys.forEach((key) => this.locked.add(key))
    this.changed()
    try {
      return await run()
    } finally {
      keys.forEach((key) => this.locked.delete(key))
      this.conversations.invalidateGitCheckout()
      this.changed()
    }
  }

  // Whether an agent works, waits or starts in dir's checkout. One in another worktree of the same
  // repository is on a branch of its own, so it is no reason to hold git here.
  private async busy(dir: string): Promise<boolean> {
    const checkout = await checkoutKey(dir)
    if (!checkout) return false
    if (this.bindings.inUse(dir)) return true
    for (const conversation of this.conversations.listAll()) {
      if (!conversation.starting && !this.conversations.isGitPending(conversation.id) && (!conversation.sessionId || conversation.chat?.turn === 'idle')) continue
      for (const project of conversation.projectPaths) if (await checkoutKey(project) === checkout) return true
    }
    return false
  }

  private async protectedRefs(key: string): Promise<Set<string>> {
    const refs = new Set<string>()
    for (const { repo, branch } of this.bindings.branches()) {
      if (await repositoryKey(repo) === key) refs.add('refs/heads/' + branch)
    }
    return refs
  }

  async status(target: GitTarget): Promise<GitStatus> {
    const dir = await this.graphDirectory(target)
    const key = await repositoryKey(dir)
    const empty: GitStatus = { git: false, directory: dir, branch: null, head: null, upstream: null, ahead: 0, behind: 0, changes: 0, branches: [], remotes: [], blocker: null, operation: null, conflicts: [] }
    if (!key) return empty
    const favorites = this.favorites.list(key)
    const [head, listing, worktrees, remotes, protectedRefs, busy, operation, conflicts] = await Promise.all([
      projectHead(dir),
      git(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)', 'refs/heads', 'refs/remotes']),
      git(dir, ['worktree', 'list', '--porcelain', '-z']), git(dir, ['remote']), this.protectedRefs(key), this.busy(dir), gitOperation(dir), conflictFiles(dir)
    ])
    const holders = new Map<string, string>()
    let folder = ''
    for (const field of worktrees.split('\0')) {
      if (field.startsWith('worktree ')) folder = field.slice(9)
      if (field.startsWith('branch ')) holders.set(field.slice(7), folder)
    }
    return {
      ...empty, git: true, directory: await gitOrNull(dir, ['rev-parse', '--show-toplevel']) ?? dir, branch: head.detached ? null : head.branch, head: head.headCommit ?? null,
      upstream: head.upstream ?? null, ahead: head.ahead ?? 0, behind: head.behind ?? 0, changes: head.changes ?? 0,
      remotes: remotes.trim().split('\n').filter(Boolean), operation, conflicts, rebase: operation === 'other' && await rebasing(dir),
      blocker: busy ? 'Agent 正在处理、等待批准或启动，请等这一轮结束。' : this.locked.has(key) ? 'Git 操作进行中。' : null,
      branches: listing.split('\n').filter(Boolean).flatMap((line) => {
        const [ref = '', sha = '', upstream = '', track = ''] = line.split('\0')
        const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref)
        if (remote?.[2] === 'HEAD') return []
        return [{ ref, name: remote?.[2] ?? ref.slice('refs/heads/'.length), remote: remote?.[1] ?? null, sha, upstream: upstream || null, worktree: holders.get(ref) ?? null, protected: protectedRefs.has(ref), favorite: favorites.has(ref), ...(upstream ? parseTrack(track) : {}) }]
      })
    }
  }

  async favorite(target: GitTarget, ref: string, favorite: boolean): Promise<void> {
    const dir = await this.checkoutDirectory(target)
    const key = await repositoryKey(dir)
    if (!key) throw new Rejection('repo-not-git')
    if (!/^refs\/(heads|remotes)\//.test(ref)) throw new Rejection('branch-not-found')
    await commitRef(dir, ref)
    this.favorites.set(key, ref, favorite)
    this.changed()
  }

  async history(target: GitTarget, ref: string, offset: number, query: string, snapshot?: string[]): Promise<GitHistory> {
    const dir = await this.graphDirectory(target)
    const head = await gitOrNull(dir, ['rev-parse', '--verify', 'HEAD'])
    const tips = snapshot
      ? snapshot.map((sha) => { if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Rejection('invalid-params', '分页起点必须是完整提交 SHA。'); return sha })
      : ref === 'all' ? [...new Set([...(await git(dir, ['for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/remotes'])).trim().split('\n').filter(Boolean), ...(head ? [head] : [])])] : head ? [await commitRef(dir, ref)] : []
    if (!tips.length) return { commits: [], tips, next: null }
    const commits: GitHistory['commits'] = []
    const needle = query.trim().toLowerCase()
    let scanned = offset
    let more = false
    // Bound work per request even when a search matches almost nothing.
    do {
      const pageStart = scanned
      const page = await logCommits(dir, tips, scanned)
      more = page.length > 100
      for (const commit of page.slice(0, 100)) {
        scanned++
        if (!needle || `${commit.subject}\n${commit.author}`.toLowerCase().includes(needle) || commit.sha.startsWith(needle)) commits.push(commit)
        if (commits.length === 100) { more = more || scanned < pageStart + page.length; break }
      }
    } while (more && commits.length < 100 && scanned - offset < 1000)
    return { commits, tips, next: more ? scanned : null }
  }

  // Local branches first, then remote ones; a remote's HEAD only points at one of its branches.
  async containing(target: GitTarget, ref: string): Promise<{ name: string; remote: boolean }[]> {
    const dir = await this.graphDirectory(target)
    const sha = await commitRef(dir, ref)
    const refs = await git(dir, ['for-each-ref', '--contains', sha, '--format=%(refname)%00%(symref)', 'refs/heads', 'refs/remotes'])
    return refs.split('\n').flatMap((line) => {
      const [name = '', symref = ''] = line.split('\0')
      return name && !symref ? [{ name: name.replace(/^refs\/(heads|remotes)\//, ''), remote: name.startsWith('refs/remotes/') }] : []
    })
  }

  async detail(target: GitTarget, ref: string, requestedParent?: string): Promise<GitDetail> {
    const dir = await this.graphDirectory(target)
    const sha = await commitRef(dir, ref)
    const commit = (await logCommits(dir, ['--max-count=1', sha]))[0]
    if (!commit) throw new Rejection('branch-not-found')
    const parent = requestedParent ?? commit.parents[0] ?? null
    if (parent && !commit.parents.includes(parent)) throw new Rejection('invalid-params', '不是这个提交的父提交。')
    return { commit, parent, message: (await git(dir, ['show', '--no-patch', '--no-show-signature', '--format=%B', sha])).trimEnd(), files: await filesBetween(dir, parent, sha) }
  }

  async diff(target: GitTarget, base: string | null, ref: string, file: string): Promise<FileDiff> {
    const dir = await this.graphDirectory(target)
    return committedDiff(dir, base ? await commitRef(dir, base) : null, await commitRef(dir, ref), file)
  }

  async compare(target: GitTarget, ref: string, direct: boolean): Promise<GitComparison> {
    const dir = await this.checkoutDirectory(target)
    const [base, targetSha] = await Promise.all([commitRef(dir, 'HEAD'), commitRef(dir, ref)])
    const ancestor = await gitOrNull(dir, ['merge-base', base, targetSha])
    if (!direct && !ancestor) throw new Rejection('git-unrelated', '没有共同祖先，请选择两端直接比较。')
    const counts = (await git(dir, ['rev-list', '--left-right', '--count', `${base}...${targetSha}`])).trim().split(/\s+/).map(Number)
    const sides = new Map((await git(dir, ['rev-list', '--left-right', `${base}...${targetSha}`])).trim().split('\n').map((line) => [line.slice(1), line.startsWith('<') ? 'current' as const : 'target' as const]))
    const commits = (await logCommits(dir, [`${base}...${targetSha}`])).slice(0, 100).map((commit) => ({ ...commit, side: sides.get(commit.sha) }))
    return { base: direct ? base : ancestor ?? base, target: targetSha, ancestor, ahead: counts[0] ?? 0, behind: counts[1] ?? 0, commits, files: await filesBetween(dir, direct ? base : ancestor, targetSha) }
  }

  async outgoing(target: GitTarget, remote: string, name: string): Promise<GitOutgoing> {
    const dir = await this.checkoutDirectory(target)
    const status = await this.status(target)
    return outgoingCommits(dir, status, remote, name, { remoteAt: remoteIn(status), validName: validBranchName(dir) })
  }

  async execute(target: GitTarget, action: GitAction): Promise<GitResult> {
    const dir = await this.checkoutDirectory(target)
    const key = await repositoryKey(dir)
    if (!key) throw new Rejection('repo-not-git')
    if (this.locked.has(key)) throw new Rejection('git-busy', '这个仓库已有 Git 操作进行中。')
    this.locked.add(key)
    this.changed()
    try {
      const status = await this.status(target)
      const blocker = checkGitOperation(target.kind, action, await this.busy(dir), status)
      if (blocker) throw new Rejection(blocker)
      await this.conversations.settleGitCheckpoints([dir])
      const result = await this.perform(target, key, status, action)
      const switched = action.kind === 'switch' || action.kind === 'detach' || (action.kind === 'create' && action.checkout)
      const currentRef = `refs/heads/${status.branch}`
      const moved = ['merge', 'pull', 'continue', 'abort'].includes(action.kind) ||
        ((action.kind === 'update' || action.kind === 'rename') && action.ref === currentRef)
      if (result.state === 'done' && (switched || moved)) {
        const after = await projectHead(dir)
        const branch = switched || after.branch !== status.branch ? after.branch ?? '分离 HEAD' : null
        const mayHaveMerged = action.kind === 'merge' || (action.kind === 'continue' && status.operation === 'merge') ||
          (action.kind === 'update' && action.method === 'merge')
        const parents = mayHaveMerged && after.headCommit !== status.head
          ? (await gitOrNull(dir, ['log', '-1', '--format=%P']))?.split(' ') : undefined
        if (parents?.[1] && parents[0] === status.head) {
          await this.conversations.recordGitChange(target.id, dir, branch, false, parents[1])
        } else {
          await this.conversations.recordGitChange(target.id, dir, branch, switched)
        }
      }
      return result
    } finally {
      this.conversations.invalidateGitCheckout()
      this.locked.delete(key)
      this.changed()
    }
  }

  private async perform(target: GitTarget, key: string, status: GitStatus, action: GitAction): Promise<GitResult> {
    const dir = target.project
    const branchAt = (ref: string) => {
      const branch = status.branches.find((branch) => branch.ref === ref)
      if (!branch) throw new Rejection('branch-not-found')
      return branch
    }
    const validName = validBranchName(dir)
    const remoteAt = remoteIn(status)
    const requireBranch = () => {
      if (!status.branch) throw new Rejection('git-no-branch', '请先检出一个本地分支。')
      return status.branch
    }
    const push = (change: { remote?: string; name?: string; from?: string } = {}) => pushBranch(dir, status, change, { remoteAt, validName })
    switch (action.kind) {
      case 'create': {
        await validName(action.name)
        const sha = await commitRef(dir, action.ref)
        await writeGit(dir, action.ref.startsWith('refs/remotes/') ? (action.checkout ? ['switch', '--track', '-c', action.name, action.ref] : ['branch', '--track', action.name, action.ref]) : action.checkout ? ['switch', '-c', action.name, sha] : ['branch', action.name, sha])
        return { state: 'done', branch: action.name }
      }
      case 'tag': {
        if (action.name.startsWith('-') || !await writeGit(dir, ['check-ref-format', `refs/tags/${action.name}`]).then(() => true, () => false)) throw new Rejection('invalid-tag-name')
        await writeGit(dir, ['tag', action.name, await commitRef(dir, action.ref)])
        break
      }
      case 'detach':
        await writeGit(dir, ['switch', '--detach', await commitRef(dir, action.ref)])
        break
      case 'switch': {
        const branch = branchAt(action.ref)
        await validName(branch.name)
        if (branch.worktree && path.resolve(branch.worktree) !== path.resolve(status.directory)) throw new Rejection('branch-elsewhere')
        if (branch.remote) {
          const local = status.branches.find((entry) => entry.ref === `refs/heads/${branch.name}`)
          if (local && local.upstream !== branch.ref) throw new Rejection('git-tracking-conflict', '同名本地分支跟踪不同目标，请从远端分支新建其他名称的分支。')
          if (local?.worktree && path.resolve(local.worktree) !== path.resolve(status.directory)) throw new Rejection('branch-elsewhere')
          await writeGit(dir, local ? ['switch', branch.name] : ['switch', '--track', '-c', branch.name, `${branch.remote}/${branch.name}`])
        } else await writeGit(dir, ['switch', branch.name])
        return { state: 'done', branch: branch.name }
      }
      case 'rename':
      case 'delete': {
        const branch = branchAt(action.ref)
        await validName(branch.name)
        if (branch.protected) throw new Rejection('git-protected', '工作台记录引用的分支不能重命名或删除。')
        if (branch.worktree && (action.kind === 'delete' || path.resolve(branch.worktree) !== path.resolve(status.directory))) throw new Rejection('branch-elsewhere', '分支正在被 worktree 使用。')
        if (action.kind === 'rename') {
          if (branch.remote) throw new Rejection('git-operation-failed', '只支持重命名本地分支。')
          await validName(action.name)
          await writeGit(dir, ['branch', '-m', branch.name, action.name])
          this.favorites.rename(key, branch.ref, `refs/heads/${action.name}`)
          return { state: 'done', branch: action.name }
        }
        if (branch.remote) {
          await writeGit(dir, ['push', remoteAt(branch.remote), '--delete', branch.name])
          if (await gitOrNull(dir, ['rev-parse', '--verify', branch.ref])) await writeGit(dir, ['update-ref', '-d', branch.ref, branch.sha])
        } else await writeGit(dir, ['branch', '-d', branch.name])
        this.favorites.set(key, branch.ref, false)
        break
      }
      case 'fetch':
        await writeGit(dir, action.remote ? ['fetch', remoteAt(action.remote)] : ['fetch', '--all'])
        break
      case 'pull': {
        requireBranch()
        if (!status.upstream) throw new Rejection('git-no-upstream', '当前分支没有 upstream，请先推送并建立跟踪。')
        const tracked = status.branches.find((entry) => entry.ref === `refs/heads/${status.branch}`)?.upstream
        const remote = tracked ? /^refs\/remotes\/([^/]+)\/(.+)$/.exec(tracked) : null
        if (!remote?.[1] || !remote[2]) throw new Rejection('git-no-upstream')
        await writeGit(dir, ['pull', '--ff-only', remoteAt(remote[1]), remote[2]])
        break
      }
      case 'update': return updateBranch(dir, status, action.ref, action.method, remoteAt)
      case 'push': return push(action)
      case 'track': return trackBranch(dir, status, action.ref, action.upstream)
      case 'commit': {
        requireBranch()
        const commit = await commitAll(dir, action.message)
        await this.conversations.recordGitChange(target.id, dir, null, false)
        if (!action.push) return { state: 'done', ...commit }
        try { return { ...await push(), commit: commit.commit } }
        catch (error) { throw new Rejection('git-push-after-commit-failed', `已提交 ${commit.commit}，但推送失败，本地提交已保留。${error instanceof Error ? error.message : ''}`) }
      }
      case 'merge': {
        requireBranch()
        await commitRef(dir, action.ref)
        try { await writeGit(dir, ['merge', '--no-edit', action.ref]) }
        catch (error) {
          if (await gitOperation(dir) === 'merge' && (await conflictFiles(dir)).length) return { state: 'conflicts' }
          throw error
        }
        break
      }
      case 'resolve': {
        if (!status.conflicts.includes(action.file)) throw new Rejection('file-not-changed', '文件不在当前冲突列表中。')
        await writeGit(dir, ['add', '--', action.file])
        break
      }
      case 'continue': return continueOperation(dir, status)
      case 'abort': return abortOperation(dir, status)
    }
    return { state: 'done' }
  }
}
