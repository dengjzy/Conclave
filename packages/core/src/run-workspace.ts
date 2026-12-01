import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { StepRun, WorkRun } from '@conclave/protocol'
import { prepareConversationWorktrees, projectHead } from './workspace'
import { folderHead } from './conversation-changes'
import { Rejection } from './rejection'

export function matterResourceIds(db: DatabaseSync, run: WorkRun): string[] {
  const defaults = db
    .prepare(
      "SELECT value FROM workbench_spaces_v2, json_each(data_json, '$.resourceIds') WHERE workbench_spaces_v2.id=?"
    )
    .all(run.spaceId)
    .map((row) => String(row.value))
  if (!run.matterId) return defaults
  const matter = db
    .prepare("SELECT value FROM matters, json_each(data_json, '$.resourceIds') WHERE matters.id=? AND space_id=?")
    .all(run.matterId, run.spaceId)
    .map((row) => String(row.value))
  return [...new Set([...defaults, ...matter])]
}

export async function workspaceForStep(db: DatabaseSync, home: string, run: WorkRun, step: StepRun, ids: string[]) {
  const references: string[] = []
  const projects: string[] = []
  const checkouts: { id: string; dir: string }[] = []
  for (const id of new Set(ids)) {
    const resource = db
      .prepare('SELECT * FROM resources WHERE id=? AND (space_id IS NULL OR space_id=?)')
      .get(id, run.spaceId)
    if (!resource) throw new Rejection('resource-not-in-space')
    if (resource.node_id !== step.hostNodeId) throw new Rejection('resource-not-on-host')
    if (resource.kind === 'database') continue
    const dir = String(resource.uri_or_path)
    if (resource.default_access === 'worktree') {
      if (resource.kind !== 'git_repo' || resource.node_id !== 'local') throw new Rejection('worktree-host-unavailable')
      checkouts.push({ id, dir })
    } else if (resource.default_access === 'read_only') references.push(dir)
    else projects.push(dir)
  }
  if (checkouts.length) {
    const worktrees = await prepareConversationWorktrees(
      step.id,
      checkouts.map((r) => r.dir),
      path.join(home, 'worktrees')
    )
    for (const [index, tree] of worktrees.entries()) {
      const commit = await folderHead(tree.dir)
      const { branch } = await projectHead(tree.dir)
      if (!commit || !branch) throw new Rejection('worktree-unavailable')
      db.prepare(
        `INSERT INTO worktree_allocations(id,run_id,step_run_id,space_id,resource_id,node_id,worktree_path,branch,base_commit,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(step_run_id,resource_id) DO NOTHING`
      ).run(
        randomUUID(),
        run.id,
        step.id,
        run.spaceId,
        checkouts[index]!.id,
        step.hostNodeId,
        tree.dir,
        branch,
        commit,
        Date.now()
      )
      projects.push(tree.dir)
    }
  }
  return { projects, references }
}
