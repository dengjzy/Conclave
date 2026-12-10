import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import type { ProjectHead } from '@conclave/protocol'
import { z } from 'zod'
import { git, gitOrNull } from './git-changes'
import { gitTopLevel, mainWorktree, projectHead } from './workspace'

const commitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const ProjectGitAnchor = z.object({
  repositoryPath: z.string(), isWorktree: z.boolean(), startCommit: commitId.optional(),
  anchorCommit: commitId.optional(), anchorPatchId: commitId.optional(), rangePatchId: commitId.optional(),
  mergedCommit: commitId.optional()
})
export type ProjectGitAnchor = z.infer<typeof ProjectGitAnchor>

async function checkoutLocation(dir: string) {
  const repository = await mainWorktree(dir)
  if (!repository) return undefined
  const checkoutPath = dir === repository ? repository : await gitTopLevel(dir)
  return checkoutPath ? { repository, isWorktree: checkoutPath !== repository, checkoutPath } : undefined
}

type CheckoutLocation = NonNullable<Awaited<ReturnType<typeof checkoutLocation>>>
function ownsCheckout(location?: CheckoutLocation, anchor?: ProjectGitAnchor): location is CheckoutLocation {
  return !!location && (!anchor || (location.repository === anchor.repositoryPath && anchor.isWorktree === location.isWorktree))
}

const diffFormat = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index', '--binary', '-p']
const logFormat = ['log', '--format=commit %H', '--no-show-signature', '--no-merges', ...diffFormat]
const PATCH_SCAN_LIMIT = 256

// Stream the patch so a large binary or a long scan never has to fit in a JS buffer.
async function patchIds(dir: string, args: string[]): Promise<Map<string, string>> {
  const options = { cwd: dir, windowsHide: true, timeout: 15_000 }
  const diff = spawn('git', ['--no-optional-locks', ...args, '--'], { ...options, stdio: ['ignore', 'pipe', 'ignore'] })
  const ids = spawn('git', ['patch-id', '--stable'], { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
  let output = ''
  ids.stdout.setEncoding('utf8').on('data', (part: string) => { output += part })
  try {
    const [[diffCode], [idsCode]] = await Promise.all([
      once(diff, 'close'), once(ids, 'close'), pipeline(diff.stdout, ids.stdin)
    ])
    if (diffCode !== 0 || idsCode !== 0) throw new Error('git patch-id failed')
    const result = new Map<string, string>()
    for (const line of output.trim().split('\n')) {
      const [id, sha] = line.split(' ')
      if (id && sha && !result.has(id)) result.set(id, sha)
    }
    return result
  } finally {
    if (diff.exitCode === null && diff.signalCode === null) diff.kill()
    if (ids.exitCode === null && ids.signalCode === null) ids.kill()
  }
}

export async function captureProjectAnchor(dir: string, startCommit?: string, previous?: ProjectGitAnchor): Promise<ProjectGitAnchor | undefined> {
  const location = await checkoutLocation(dir)
  if (!ownsCheckout(location, previous)) return undefined
  const { repository, isWorktree } = location
  const anchorCommit = await gitOrNull(dir, ['rev-parse', '--verify', 'HEAD']) ?? undefined
  const start = startCommit ?? previous?.startCommit ?? anchorCommit
  if (previous?.repositoryPath === repository && previous.isWorktree === isWorktree &&
      previous.anchorCommit === anchorCommit && previous.startCommit === start) return previous
  const record = { repositoryPath: repository, isWorktree, startCommit: start, anchorCommit }
  if (!anchorCommit) return record
  const firstId = (args: string[]) => patchIds(dir, args).then(ids => ids.keys().next().value, () => undefined)
  const [anchorPatchId, rangePatchId] = await Promise.all([
    firstId(['show', '--format=commit %H', '--no-show-signature', '--diff-merges=first-parent', ...diffFormat, anchorCommit]),
    start && start !== anchorCommit && commitId.safeParse(start).success
      ? firstId(['diff', ...diffFormat, start, anchorCommit]) : undefined
  ])
  return { ...record, anchorPatchId, rangePatchId }
}

// Adjacent RPC batches share status and ref reads. Mutations can invalidate a batch immediately.
class RecentReads<T> {
  private readonly values = new Map<string, { until: number; promise: Promise<T> }>()
  get(key: string, fetch: () => Promise<T>): Promise<T> {
    const cached = this.values.get(key)
    if (cached && Date.now() < cached.until) return cached.promise
    const entry = { until: Infinity, promise: fetch() }
    this.values.set(key, entry)
    if (this.values.size > 256) this.values.delete(this.values.keys().next().value!)
    entry.promise.then(() => { entry.until = Date.now() + 400 }, () => { entry.until = 0 })
    return entry.promise
  }
  clear() { this.values.clear() }
}

class RepositoryHistory {
  private readonly reachable = new Map<string, Promise<boolean>>()
  private preferredPatches?: Promise<Map<string, string>>
  private otherPatches?: Promise<Map<string, string>>

  constructor(readonly dir: string, readonly signature: string, readonly tips: string[], readonly preferred?: string) {}

  contains(sha?: string): Promise<boolean> {
    if (!sha || !commitId.safeParse(sha).success || !this.tips.length) return Promise.resolve(false)
    if (this.tips.includes(sha)) return Promise.resolve(true)
    const cached = this.reachable.get(sha)
    if (cached) return cached
    // A dangling object still passes rev-parse. Subtract exactly the tips the graph can display.
    const found = git(this.dir, ['rev-list', '-1', sha, '--not', ...this.tips, '--']).then(output => !output.trim(), () => false)
    this.reachable.set(sha, found)
    return found
  }

  async equivalent(anchor: ProjectGitAnchor) {
    if (!anchor.anchorPatchId && !anchor.rangePatchId) return undefined
    const match = (ids: Map<string, string>) => ids.get(anchor.rangePatchId ?? '') ?? ids.get(anchor.anchorPatchId ?? '')
    const scan = (...refs: string[]) => patchIds(this.dir, [...logFormat, `--max-count=${PATCH_SCAN_LIMIT}`, ...refs])
    if (this.preferred) {
      this.preferredPatches ??= scan(this.preferred).catch(() => { this.preferredPatches = undefined; return new Map() })
      const found = match(await this.preferredPatches)
      if (found) return found
    }
    const others = this.tips.filter(sha => sha !== this.preferred)
    if (!others.length) return undefined
    this.otherPatches ??= scan(...others, ...(this.preferred ? ['--not', this.preferred] : []))
      .catch(() => { this.otherPatches = undefined; return new Map() })
    return match(await this.otherPatches)
  }
}

export class ProjectAnchorReader {
  private readonly locations = new RecentReads<CheckoutLocation | undefined>()
  private readonly statuses = new RecentReads<Awaited<ReturnType<typeof projectHead>>>()
  private readonly refs = new RecentReads<RepositoryHistory>()
  private readonly histories = new Map<string, RepositoryHistory>()

  invalidate() { this.locations.clear(); this.statuses.clear(); this.refs.clear() }

  async graphDirectory(path: string, anchor?: ProjectGitAnchor): Promise<string> {
    if (!anchor || anchor.repositoryPath === path) return path
    const location = await this.locations.get(path, () => checkoutLocation(path))
    return ownsCheckout(location, anchor) ? path : anchor.repositoryPath
  }

  private history(dir: string) {
    return this.refs.get(dir, async () => {
      const [listing, head] = await Promise.all([
        gitOrNull(dir, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes']),
        gitOrNull(dir, ['rev-parse', '--verify', 'HEAD'])
      ])
      const signature = `${head}\n${listing}`
      const old = this.histories.get(dir)
      if (old?.signature === signature) return old
      const branches = new Map<string, string>()
      for (const line of (listing ?? '').split('\n')) {
        const [ref, sha] = line.split(' ')
        if (ref && sha) branches.set(ref, sha)
      }
      const tips = [...new Set([...branches.values(), ...(head ? [head] : [])])]
      const preferred = branches.get('refs/heads/main') ?? branches.get('refs/heads/master') ?? head ?? undefined
      const history = new RepositoryHistory(dir, signature, tips, preferred)
      this.histories.set(dir, history)
      if (this.histories.size > 64) this.histories.delete(this.histories.keys().next().value!)
      return history
    })
  }

  async read(path: string, anchor?: ProjectGitAnchor, legacyStart?: string): Promise<ProjectHead> {
    const [location, status] = await Promise.all([
      this.locations.get(path, () => checkoutLocation(path)), this.statuses.get(path, () => projectHead(path))
    ])
    const checkoutExists = ownsCheckout(location, anchor)
    const repository = checkoutExists ? location.repository : anchor?.repositoryPath
    const isWorktree = checkoutExists ? location.isWorktree : anchor?.isWorktree
    const startCommit = anchor?.startCommit ?? legacyStart
    const head: ProjectHead = { path, ...(checkoutExists ? status : { branch: null, detached: false }),
      repository, isWorktree, checkoutExists, checkoutPath: checkoutExists ? location.checkoutPath : undefined,
      startCommit, anchorCommit: anchor?.anchorCommit }
    if (checkoutExists && isWorktree && head.headCommit) {
      return { ...head, resolvedCommit: head.headCommit, anchorSource: 'worktree' }
    }
    if (!repository) return head
    if (!anchor?.anchorCommit && !startCommit) return anchor ? { ...head, anchorSource: 'outside' } : head
    const history = await this.history(repository)
    if (anchor?.anchorCommit && await history.contains(anchor.anchorCommit)) {
      return { ...head, resolvedCommit: anchor.anchorCommit, anchorSource: 'anchor' }
    }
    if (anchor?.mergedCommit && await history.contains(anchor.mergedCommit)) {
      return { ...head, resolvedCommit: anchor.mergedCommit, anchorSource: 'merged' }
    }
    const equivalent = anchor && await history.equivalent(anchor)
    if (equivalent) return { ...head, resolvedCommit: equivalent, anchorSource: 'patch' }
    if (startCommit && await history.contains(startCommit)) return { ...head, resolvedCommit: startCommit, anchorSource: 'start' }
    return { ...head, anchorSource: 'outside' }
  }
}
