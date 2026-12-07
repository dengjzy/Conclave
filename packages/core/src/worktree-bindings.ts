import type { DatabaseSync } from 'node:sqlite'
import { TaskStatus } from '@conclave/protocol'

function hasArchive(db: DatabaseSync, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
}

export function archivedCheckouts(db: DatabaseSync) {
  if (!hasArchive(db, '_legacy_tasks')) return []
  const rows = hasArchive(db, '_legacy_task_repos')
    ? db.prepare(`SELECT t.id,t.status,r.worktree_path FROM _legacy_tasks t LEFT JOIN _legacy_task_repos r
        ON t.id=r.task_id ORDER BY t.id,r.position`).all()
    : db.prepare('SELECT id,status,NULL AS worktree_path FROM _legacy_tasks ORDER BY id').all()
  const tasks = new Map<string, { id: string; status: TaskStatus; repos: { worktreePath: string }[] }>()
  for (const row of rows) {
    const id = String(row.id)
    const owner = tasks.get(id) ?? { id, status: TaskStatus.parse(row.status), repos: [] }
    if (typeof row.worktree_path === 'string') owner.repos.push({ worktreePath: row.worktree_path })
    tasks.set(id, owner)
  }
  return [...tasks.values()]
}

export function boundBranches(db: DatabaseSync) {
  const archived = hasArchive(db, '_legacy_task_repos')
    ? 'SELECT path AS repo,branch FROM _legacy_task_repos WHERE branch IS NOT NULL UNION '
    : ''
  return db
    .prepare(
      archived + `SELECT r.uri_or_path AS repo,a.branch FROM worktree_allocations a JOIN resources r ON r.id=a.resource_id`
    )
    .all()
    .map((row) => ({ repo: String(row.repo), branch: String(row.branch) }))
}

export function hasUnfinishedAllocation(db: DatabaseSync, dir: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM worktree_allocations a JOIN step_runs s ON s.id=a.step_run_id
    WHERE a.worktree_path=? AND s.status NOT IN ('succeeded','failed','cancelled')`).get(dir))
}
