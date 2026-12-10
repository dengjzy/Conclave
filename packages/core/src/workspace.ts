import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { worktreeOwnerPrefix } from '@conclave/protocol'
import { Rejection } from './rejection'
import { execFileAsync } from './hidden-exec'
import { repositoryKey } from './git-repository'


export function normalizeRepoPath(input: string): string {
  const expanded = input === '~' || /^~[\\/]/.test(input) ? path.join(os.homedir(), input.slice(1)) : input
  if (!path.isAbsolute(expanded)) {
    throw new Rejection('repo-path-not-absolute', `repo path must be absolute: ${input}`)
  }
  return path.normalize(expanded)
}

async function entry(dir: string) {
  try {
    return await lstat(dir)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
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
  headCommit?: string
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
  const oid = header('oid')
  const detached = head === '(detached)'
  const counts = header('ab')?.match(/^\+(\d+) -(\d+)$/)
  return {
    branch: detached ? oid?.slice(0, 7) ?? null : head,
    ...(oid && oid !== '(initial)' ? { headCommit: oid } : {}),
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

async function isLinkedCheckout(topLevel: string, dir: string): Promise<boolean> {
  const canonical = await realpath(dir)
  if (await gitTopLevel(canonical) !== canonical) return false
  const { stdout } = await execFileAsync('git', ['-C', topLevel, 'worktree', 'list', '--porcelain', '-z'])
  const listed = stdout.split('\0\0').slice(1).some((record) => record.split('\0', 1)[0] === `worktree ${canonical}`)
  if (!listed) return false
  const repo = await repositoryKey(topLevel)
  return repo !== null && repo === await repositoryKey(canonical)
}

async function addWorktree(topLevel: string, dir: string, args: readonly string[]): Promise<void> {
  // A checkout deleted by hand can leave a registration. Never remove an existing directory.
  if (!await entry(dir)) await execFileAsync('git', ['-C', topLevel, 'worktree', 'remove', dir]).catch(() => {})
  await execFileAsync('git', ['-C', topLevel, 'worktree', 'add', ...args])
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
    if (!topLevel) throw new Rejection('worktree-not-git', `Cannot isolate ${project}: it is not a Git working tree. Choose a Git checkout or turn off worktree isolation.`)
    if (topLevels.includes(topLevel)) throw new Rejection('repo-duplicate', 'two entries point into the same git repo')
    topLevels.push(topLevel)
  }
  const taken = new Set<string>()
  const made: ConversationWorktree[] = []
  const ownerDir = path.join(worktreesRoot, shortId)
  for (const topLevel of topLevels) {
    const dir = path.join(ownerDir, uniqueName(path.basename(topLevel), taken))
    try {
      await mkdir(ownerDir, { recursive: true })
      if (!(await entry(ownerDir))?.isDirectory()) throw new Error(`Not a worktree allocation directory: ${ownerDir}`)
      const existing = await entry(dir)
      if (existing) {
        if (!existing.isDirectory() || !await isLinkedCheckout(topLevel, dir)) {
          throw new Error(`The destination is occupied and is not a linked worktree of this repository: ${dir}`)
        }
        made.push({ topLevel, dir, created: false })
        continue
      }
      const branched = !(await branchExists(topLevel, branch))
      // --no-track: the branch is the conversation's own, not a copy of the one it started from.
      const base = topLevel === topLevels[0] && primaryStart ? primaryStart : 'HEAD'
      await addWorktree(topLevel, dir, branched ? ['--quiet', '--no-track', '-b', branch, dir, base] : ['--quiet', dir, branch])
      made.push({ topLevel, dir, created: true })
    } catch (error) {
      // Earlier checkouts may already contain work (for example from a Git hook).
      if ((await entry(ownerDir).catch(() => null))?.isDirectory()) await rmdir(ownerDir).catch(() => {})
      const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : ''
      const detail = stderr || (error instanceof Error ? error.message : String(error))
      throw new Rejection('worktree-failed', `Cannot isolate ${topLevel}: ${detail}. Fix the checkout or choose another project and retry.`)
    }
  }
  return made
}
