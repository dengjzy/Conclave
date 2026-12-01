import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Matter, WorkbenchSpaceV2 } from '@conclave/protocol'
import { applyLegacyMigrations } from './legacy-database'
import { MIGRATIONS, TaskStore } from './task-store'
import { backfillWorkflowHistory } from './workflow-history'

it('imports a shared workspace repository once and preserves v2 edits on a second history import', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'conclave-history-'))
  const file = path.join(root, 'v71.db')
  const legacy = new DatabaseSync(file)
  const folder = path.join(root, 'projects', 'alpha')
  let store: TaskStore | undefined
  try {
    applyLegacyMigrations(legacy, MIGRATIONS.slice(0, 71))
    const space = { id: 'engineering', name: 'Engineering', projectPaths: [folder], createdAt: 1, updatedAt: 4 }
    legacy
      .prepare('INSERT INTO workbench_spaces(id,position,data,created_at,updated_at) VALUES (?,1,?,1,4)')
      .run(space.id, JSON.stringify(space))
    legacy
      .prepare(
        "INSERT INTO tasks(id,space_id,title,status,created_at,updated_at) VALUES ('old-id',?,'Investigate','pending',2,3)"
      )
      .run(space.id)
    legacy.prepare("INSERT INTO task_repos(task_id,position,path) VALUES ('old-id',0,?)").run(folder)
    store = new TaskStore(file)
    const db = store.database()
    const storedSpace = () =>
      WorkbenchSpaceV2.parse(
        JSON.parse(String(db.prepare('SELECT data_json FROM workbench_spaces_v2 WHERE id=?').get(space.id)?.data_json))
      )
    const matter = Matter.parse(JSON.parse(String(db.prepare('SELECT data_json FROM matters').get()?.data_json)))
    expect(matter.resourceIds).toEqual(storedSpace().resourceIds)
    const repo = db.prepare('SELECT id,label,kind,default_access,uri_or_path FROM resources').all()
    expect(repo).toEqual([
      { id: matter.resourceIds[0], label: 'alpha', kind: 'git_repo', default_access: 'worktree', uri_or_path: folder }
    ])
    db.prepare("UPDATE workbench_spaces_v2 SET data_json=json_set(data_json,'$.name','Revised') WHERE id=?").run(
      space.id
    )
    backfillWorkflowHistory(db)
    expect(storedSpace().name).toBe('Revised')
    expect(db.prepare('SELECT id FROM matters').all()).toEqual([{ id: matter.id }])
    expect(db.prepare('SELECT id FROM resources').all()).toEqual([{ id: matter.resourceIds[0] }])
    expect(legacy.prepare('SELECT title FROM tasks').get()?.title).toBe('Investigate')
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(72)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    legacy.close()
    store?.close()
    rmSync(root, { recursive: true, force: true })
  }
})
