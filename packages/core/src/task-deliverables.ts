import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Task, TaskDeliverable, TaskRepoCommit, TaskRepoSummary } from '@conclave/protocol'

function runGit(cwd: string, args: readonly string[]): string | null {
  if (!existsSync(cwd)) return null
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000
    }).trim()
  } catch {
    return null
  }
}

function summarizeRepo(repo: Task['repos'][number]): TaskRepoSummary | null {
  if (repo.reference) return null
  const hasGitWorktree = Boolean(repo.worktreePath && existsSync(path.join(repo.worktreePath, '.git')))
  const cwd = hasGitWorktree && repo.worktreePath ? repo.worktreePath : repo.path
  const base = repo.start?.commit
  const tip = repo.branch ?? (repo.worktreePath ? 'HEAD' : null)
  if (!base || !tip) {
    if (!repo.branch) return null
    return { path: repo.path, branch: repo.branch, commitCount: 0, commits: [] }
  }
  const range = `${base}..${tip}`
  const countRaw = runGit(cwd, ['rev-list', '--count', range, '--'])
  const commitCount = countRaw !== null && /^\d+$/.test(countRaw) ? Number(countRaw) : 0
  const logRaw = commitCount > 0 ? runGit(cwd, ['log', '--format=%h%x09%s', '-n', '50', range, '--']) : null
  const commits: TaskRepoCommit[] = logRaw
    ? logRaw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf('\t')
          return tab === -1
            ? { sha: line.slice(0, 12), subject: '' }
            : { sha: line.slice(0, tab), subject: line.slice(tab + 1) }
        })
    : []
  return {
    path: repo.path,
    branch: repo.branch,
    commitCount,
    commits
  }
}

export function captureTaskDeliverables(
  task: Pick<Task, 'repos' | 'deliverables'>,
  now: number = Date.now()
): TaskDeliverable {
  const repos = task.repos
    .map((repo) => summarizeRepo(repo))
    .filter((summary): summary is TaskRepoSummary => summary !== null)
  return {
    capturedAt: now,
    repos,
    artifacts: task.deliverables?.artifacts ?? [],
    metrics: task.deliverables?.metrics ?? {}
  }
}
