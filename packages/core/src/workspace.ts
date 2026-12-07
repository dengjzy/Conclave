import { mkdir, rmdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { worktreeOwnerPrefix } from '@conclave/protocol'
import { Rejection } from './rejection'
import { execFileAsync } from './hidden-exec'


export function normalizeRepoPath(input: string): string {
  const expanded = input === '~' || /^~[\\/]/.test(input) ? path.join(os.homedir(), input.slice(1)) : input
  if (!path.isAbsolute(expanded)) {
    throw new Rejection('repo-path-not-absolute', `repo path must be absolute: ${input}`)
  }
  return path.normalize(expanded)
}

async function isDirectory(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

export async function gitTopLevel(dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'rev-parse', '--show-toplevel'])
    return path.normalize(stdout.trim())
  } catch {
    return null
  }
}

export async function mainWorktree(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'worktree', 'list', '--porcelain', '-z'])
    const first = stdout.split('\0', 1)[0]
    return first?.startsWith('worktree ') ? path.normalize(first.slice('worktree '.length)) : undefined
  } catch {
    return undefined
  }
}

export type ProjectStatus = {
  branch: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  changes: number
}

const NOT_A_REPO: ProjectStatus = { branch: null, detached: false, upstream: null, ahead: 0, behind: 0, changes: 0 }

// One status call gives the branch, its upstream and the uncommitted count. --no-optional-locks
// keeps it off index.lock, which the agent's own git commands in the same folder would trip on.
export async function projectHead(dir: string): Promise<ProjectStatus> {
  let stdout: string
  try {
    ({ stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', dir, 'status', '--porcelain=v2', '--branch']))
  } catch {
    return NOT_A_REPO
  }
  const lines = stdout.split('\n').filter(Boolean)
  const header = (key: string) => lines.find((line) => line.startsWith(`# branch.${key} `))?.slice(`# branch.${key} `.length) ?? null
  const head = header('head')
  const detached = head === '(detached)'
  const counts = header('ab')?.match(/^\+(\d+) -(\d+)$/)
  return {
    branch: detached ? header('oid')?.slice(0, 7) ?? null : head,
    detached,
    upstream: header('upstream'),
    ahead: Number(counts?.[1] ?? 0),
    behind: Number(counts?.[2] ?? 0),
    changes: lines.filter((line) => !line.startsWith('#')).length
  }
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

function uniqueName(base: string, taken: Set<string>): string {
  let name = base
  for (let n = 2; taken.has(name); n++) {
    name = `${base}-${n}`
  }
  taken.add(name)
  return name
}

async function worktreeGit(dir: string, args: readonly string[]): Promise<void> {
  try {
    await execFileAsync('git', ['-C', dir, ...args])
  } catch (error) {
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : ''
    throw new Rejection('worktree-failed', stderr || `git ${args.join(' ')} failed`)
  }
}

// `args` add the worktree at `worktreePath`.
async function addWorktree(topLevel: string, worktreePath: string, args: readonly string[]): Promise<void> {
  await mkdir(path.dirname(worktreePath), { recursive: true })
  // A folder deleted by hand leaves git's record of it, which refuses the path. Only that record
  // goes, not every lost one as prune would, and without force, so a locked worktree stays.
  try {
    await execFileAsync('git', ['-C', topLevel, 'worktree', 'remove', worktreePath])
  } catch {
    // Never recorded, or locked: adding says why if it still cannot.
  }
  await worktreeGit(topLevel, ['worktree', 'add', ...args])
}

// A conversation started in worktrees: each project's repo gets one under the conversation's
// directory, on a branch of its own from what the project has checked out. Uncommitted changes
// stay behind in the project. A start tried again with the same id finds what it laid out.
// primaryStart: the commit the first project's branch starts from, where the user picked one;
// every other one starts from its project's HEAD.
export type ConversationWorktree = { dir: string; topLevel: string; created: boolean }

export async function prepareConversationWorktrees(conversationId: string, projects: readonly string[], worktreesRoot: string, primaryStart?: string): Promise<ConversationWorktree[]> {
  const shortId = worktreeOwnerPrefix(conversationId)
  const branch = `conclave/${shortId}`
  const topLevels: string[] = []
  for (const project of projects) {
    const topLevel = await gitTopLevel(project)
    if (!topLevel) throw new Rejection('worktree-not-git', `not a git repo: ${project}`)
    if (topLevels.includes(topLevel)) throw new Rejection('repo-duplicate', 'two entries point into the same git repo')
    topLevels.push(topLevel)
  }
  const taken = new Set<string>()
  const made: { topLevel: string; dir: string; branched: boolean; created: boolean }[] = []
  try {
    for (const topLevel of topLevels) {
      const dir = path.join(worktreesRoot, shortId, uniqueName(path.basename(topLevel), taken))
      if (await isDirectory(dir)) {
        made.push({ topLevel, dir, branched: false, created: false })
        continue
      }
      const branched = !(await branchExists(topLevel, branch))
      // --no-track: the branch is the conversation's own, not a copy of the one it started from.
      const base = topLevel === topLevels[0] && primaryStart ? primaryStart : 'HEAD'
      await addWorktree(topLevel, dir, branched ? ['--quiet', '--no-track', '-b', branch, dir, base] : ['--quiet', dir, branch])
      made.push({ topLevel, dir, branched, created: true })
    }
  } catch (error) {
    // What this start laid out holds nothing yet, and goes without force; a leftover it picked up stays.
    for (const { topLevel, dir, branched } of made) {
      if (!branched) continue
      await execFileAsync('git', ['-C', topLevel, 'worktree', 'remove', dir]).catch(() => {})
      await execFileAsync('git', ['-C', topLevel, 'branch', '-d', branch]).catch(() => {})
    }
    await rmdir(path.join(worktreesRoot, shortId)).catch(() => {})
    throw error
  }
  return made.map(({ dir, topLevel, created }) => ({ dir, topLevel, created }))
}
