import type { TurnCheckpoint } from '@conclave/protocol'
import { gitOrNull } from './git-changes'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'

const GIT_NO_LOCK_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0'
}

const COMMIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'Conclave Checkpoint',
  GIT_AUTHOR_EMAIL: 'checkpoint@conclave.local',
  GIT_COMMITTER_NAME: 'Conclave Checkpoint',
  GIT_COMMITTER_EMAIL: 'checkpoint@conclave.local'
}

export type HiddenCheckpoint = {
  ref: string
  commit: string
  cleanHead: boolean
}

function runGit(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = GIT_NO_LOCK_ENV): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env }).trim()
}

function tryRevParse(cwd: string, rev: string): string | null {
  const result = spawnSync('git', ['-C', cwd, 'rev-parse', '--verify', rev], {
    encoding: 'utf8',
    env: GIT_NO_LOCK_ENV
  })
  if (result.status !== 0) return null
  const sha = result.stdout.trim()
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null
}

function resolveGitDir(cwd: string): string | null {
  if (!existsSync(cwd)) return null
  const inside = spawnSync('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    env: GIT_NO_LOCK_ENV
  })
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') return null
  const rawGitDir = runGit(cwd, ['rev-parse', '--git-dir'])
  return path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(cwd, rawGitDir)
}

function commitIdentityEnv(cwd: string): Record<string, string> {
  const name = spawnSync('git', ['-C', cwd, 'config', '--get', 'user.name'], { encoding: 'utf8', env: GIT_NO_LOCK_ENV })
  const email = spawnSync('git', ['-C', cwd, 'config', '--get', 'user.email'], { encoding: 'utf8', env: GIT_NO_LOCK_ENV })
  return {
    ...(name.status === 0 && name.stdout.trim() ? {} : { GIT_AUTHOR_NAME: COMMIT_IDENTITY_ENV.GIT_AUTHOR_NAME, GIT_COMMITTER_NAME: COMMIT_IDENTITY_ENV.GIT_COMMITTER_NAME }),
    ...(email.status === 0 && email.stdout.trim() ? {} : { GIT_AUTHOR_EMAIL: COMMIT_IDENTITY_ENV.GIT_AUTHOR_EMAIL, GIT_COMMITTER_EMAIL: COMMIT_IDENTITY_ENV.GIT_COMMITTER_EMAIL })
  }
}

export function checkpointRefName(scope: 'chat' | 'flow', ownerId: string, itemId: string): string {
  const safeOwner = ownerId.replace(/[^A-Za-z0-9._-]/g, '_')
  const safeItem = itemId.replace(/[^A-Za-z0-9._-]/g, '_')
  return `refs/conclave/checkpoints/${scope}/${safeOwner}/${safeItem}`
}

// Captures the full working tree (tracked + untracked, excluding .gitignore entries) into a
// hidden git ref without modifying the user's real index, HEAD, or branch commit history.
export function captureHiddenCheckpoint(options: {
  cwd: string
  ref: string
  previousRef?: string | null
  message?: string
}): HiddenCheckpoint | null {
  const gitDir = resolveGitDir(options.cwd)
  if (!gitDir) return null

  const head = tryRevParse(options.cwd, 'HEAD')
  const status = runGit(options.cwd, [
    '-c', 'core.fsmonitor=false',
    'status', '--porcelain=v2', '--untracked-files=normal', '--ignore-submodules=none'
  ])
  const dirtyLines = status.split(/\r?\n/).filter((line) => line.length > 0 && !line.startsWith('# '))

  if (head && dirtyLines.length === 0) {
    runGit(options.cwd, ['update-ref', options.ref, head])
    return { ref: options.ref, commit: head, cleanHead: true }
  }

  const tempIndex = path.join(gitDir, `conclave-cp-index-${randomUUID()}`)
  const env: NodeJS.ProcessEnv = {
    ...GIT_NO_LOCK_ENV,
    ...commitIdentityEnv(options.cwd),
    GIT_INDEX_FILE: tempIndex
  }
  const indexFlags = ['-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.ignorestat=false']
  try {
    if (head) {
      runGit(options.cwd, [...indexFlags, 'read-tree', head], env)
    }
    runGit(options.cwd, [...indexFlags, 'add', '-A', '--', '.'], env)
    const tree = runGit(options.cwd, [...indexFlags, 'write-tree'], env)
    const parent = (options.previousRef ? tryRevParse(options.cwd, options.previousRef) : null) ?? head
    const commitArgs = parent
      ? ['commit-tree', tree, '-p', parent, '-m', options.message ?? 'conclave checkpoint']
      : ['commit-tree', tree, '-m', options.message ?? 'conclave checkpoint']
    const commit = runGit(options.cwd, commitArgs, env)
    runGit(options.cwd, ['update-ref', options.ref, commit], GIT_NO_LOCK_ENV)
    return { ref: options.ref, commit, cleanHead: false }
  } finally {
    rmSync(tempIndex, { force: true })
  }
}

// Dirty checkpoints can parent other hidden snapshots. Only a recorded snapshot with the
// generated subject is skipped; an ordinary commit saved by a clean checkpoint is the baseline.
export async function checkpointBaseline(cwd: string, checkpoints: readonly TurnCheckpoint[]): Promise<string | undefined> {
  const latest = checkpoints[0]
  if (!latest || latest.repoPath !== cwd) return undefined
  const snapshots = new Map(checkpoints.map((cp) => [cp.commit, `conclave turn ${cp.turnItemId}`]))
  const history = await gitOrNull(cwd, ['log', '--first-parent', `--max-count=${Math.min(snapshots.size + 1, 1024)}`,
    '--format=%H%x00%s', latest.commit, '--'])
  for (const line of history?.split('\n') ?? []) {
    const [sha, subject] = line.split('\0')
    if (sha && snapshots.get(sha) !== subject) return sha
  }
  return undefined
}

// Restores the working tree to a previously captured hidden ref or commit SHA without creating
// commits or moving HEAD; untracked non-ignored files added afterwards are cleaned away.
export function restoreHiddenCheckpoint(options: { cwd: string; refOrCommit: string }): boolean {
  const gitDir = resolveGitDir(options.cwd)
  if (!gitDir) return false
  const commit = tryRevParse(options.cwd, options.refOrCommit)
  if (!commit) return false
  runGit(options.cwd, ['-c', 'core.fsmonitor=false', 'read-tree', '--reset', '-u', commit])
  runGit(options.cwd, ['clean', '-fd'])
  return true
}

export function diffHiddenCheckpoints(options: {
  cwd: string
  fromRef: string
  toRef?: string
}): string {
  const gitDir = resolveGitDir(options.cwd)
  if (!gitDir) return ''
  const from = tryRevParse(options.cwd, options.fromRef)
  if (!from) return ''
  if (options.toRef) {
    const to = tryRevParse(options.cwd, options.toRef)
    if (!to) return ''
    return execFileSync('git', ['-C', options.cwd, 'diff', '--no-ext-diff', from, to], { encoding: 'utf8', env: GIT_NO_LOCK_ENV })
  }
  return execFileSync('git', ['-C', options.cwd, 'diff', '--no-ext-diff', from], { encoding: 'utf8', env: GIT_NO_LOCK_ENV })
}

export function deleteHiddenCheckpoints(cwd: string, refs: readonly string[]): void {
  const gitDir = resolveGitDir(cwd)
  if (!gitDir) return
  for (const ref of refs) {
    spawnSync('git', ['-C', cwd, 'update-ref', '-d', ref], { encoding: 'utf8', env: GIT_NO_LOCK_ENV })
  }
}
