import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Matter, WorkbenchSpaceV2, WorkflowSpaceInput, ResourceInput, WorkflowDefinition, TriggerInput } from '@conclave/protocol'
import { applyLegacyMigrations } from './legacy-database'
import { MIGRATIONS, migrateCoreDatabase } from './core-database'
import { HistoricalWorkbenchRows } from '../test/historical-workbench-rows'
import { backfillWorkflowHistory } from './workflow-history'

it('imports a shared workspace repository once and preserves v2 edits on a second history import', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'conclave-history-'))
  const file = path.join(root, 'v71.db')
  const legacy = new DatabaseSync(file)
  const folder = path.join(root, 'projects', 'alpha')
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
    migrateCoreDatabase(legacy, 72)
    const db = legacy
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
    rmSync(root, { recursive: true, force: true })
  }
})

function withPhaseA(check: (db: DatabaseSync, catalog: HistoricalWorkbenchRows) => void): void {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('PRAGMA foreign_keys=ON')
    applyLegacyMigrations(db, MIGRATIONS.slice(0, 71))
    const sourceSpace = { id: 'lab', name: 'Lab', projectPaths: ['/initial'], createdAt: 1, updatedAt: 2 }
    db.prepare("INSERT INTO workbench_spaces VALUES('lab',1,?,1,2)").run(JSON.stringify(sourceSpace))
    db.prepare(`INSERT INTO tasks(id,title,details,space_id,status,created_at,updated_at,custom_fields)
      VALUES(?,'Initial','','lab','pending',1,2,?)`).run(taskId, JSON.stringify({ owner: 'A', priority: 'high' }))
    db.exec(`INSERT INTO conversations(id,task_id,space_id,title,title_locked,agent,workspace_path,managed_workspace,created_at,updated_at)
      VALUES('39d74061-3ed9-4804-8188-23f5bdc6cb21','2b69a250-4cf0-42af-8144-f6a00d389776','lab','Original chat',0,'claude','/tmp/chat',0,1,2)`)
    migrateCoreDatabase(db, 72)
    check(db, new HistoricalWorkbenchRows(db))
  } finally { db.close() }
}

const taskId = '2b69a250-4cf0-42af-8144-f6a00d389776'
const chatId = '39d74061-3ed9-4804-8188-23f5bdc6cb21'

it.each([{}, { assignee: 'A', priority: 'low' }])('imports the complete custom field record after a v18 field edit: %j', (fields) => {
  withPhaseA((db, catalog) => {
    expect(catalog.matter(taskId).customFields).toEqual({ owner: 'A', priority: 'high' })
    const raw = JSON.stringify(fields)
    db.prepare('UPDATE tasks SET custom_fields=?, updated_at=3 WHERE id=?').run(raw, taskId)
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId).customFields).toEqual(fields)
    expect(db.prepare('SELECT custom_fields,updated_at FROM _legacy_tasks WHERE id=?').get(taskId))
      .toEqual({ custom_fields: raw, updated_at: 3 })
    backfillWorkflowHistory(db)
    expect(catalog.matter(taskId).customFields).toEqual(fields)
  })
})

it.each(['lab', 'default'])('preserves a newer v2 field edit when the older v18 task is in %s', (spaceId) => {
  withPhaseA((db, catalog) => {
    const raw = JSON.stringify({ assignee: 'legacy' })
    db.prepare('UPDATE tasks SET custom_fields=?, space_id=?, updated_at=3 WHERE id=?').run(raw, spaceId, taskId)
    const edited = catalog.saveMatter({ ...catalog.matter(taskId), title: 'Current v2', kind: 'review', customFields: { reviewer: 'B' } })
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId)).toEqual(edited)
    expect(db.prepare('SELECT custom_fields,space_id FROM _legacy_tasks WHERE id=?').get(taskId))
      .toEqual({ custom_fields: raw, space_id: spaceId })
    if (spaceId !== edited.spaceId) {
      const [imported] = catalog.matters(spaceId)
      expect(imported).toMatchObject({ title: 'Initial', kind: 'item', customFields: { assignee: 'legacy' } })
      expect(imported!.id).not.toBe(taskId)
      expect(catalog.runs({ matterId: imported!.id, spaceId })).toHaveLength(1)
    }
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

it('reconciles newer legacy values, position-only edits and v2-only configuration before archive', () => {
  withPhaseA((db, catalog) => {
    const extra = catalog.saveResource(ResourceInput.parse({
      spaceId: 'lab', kind: 'database', label: 'Notes', defaultAccess: 'read_only', uriOrPath: 'reports.sqlite'
    }))
    const old = catalog.spaces().find(s => s.id === 'lab')!
    const edits = catalog.saveSpace(WorkflowSpaceInput.parse({
      ...old, fields: [{ key: 'owner', label: 'Owner', type: 'text' }], resourceIds: [...old.resourceIds, extra.id]
    }))
    const later = edits.updatedAt + 1
    db.prepare("UPDATE workbench_spaces SET data=json_set(data,'$.name','FW','$.projectPaths',json(?)),updated_at=?,position=9 WHERE id='lab'")
      .run(JSON.stringify(['/new']), later)
    db.prepare("UPDATE tasks SET title='Revised',details='From Phase A',status='review',updated_at=? WHERE id=?").run(later, taskId)
    db.prepare("UPDATE conversations SET title='Revised chat',updated_at=? WHERE id=?").run(later, chatId)
    db.prepare("INSERT INTO capability_runs(id,task_id,request_id,action_id,node_id,node_label,audio_hash,status,error,created_at) VALUES('failed',?,'fail','transcribe','local','Local','sha','failed','recording missing',2)").run(taskId)
    migrateCoreDatabase(db)
    const current = catalog.spaces().find(s => s.id === 'lab')!
    expect(current).toMatchObject({ name: 'FW', fields: edits.fields, updatedAt: later })
    expect(current.resourceIds).toContain(extra.id)
    expect(current.resourceIds).not.toContain(old.resourceIds[0])
    expect(current.resourceIds.map(id => catalog.resource(id).uriOrPath).sort()).toEqual(['/new', 'reports.sqlite'])
    expect(db.prepare("SELECT position FROM workbench_spaces_v2 WHERE id='lab'").get()?.position).toBe(9)
    expect(catalog.matter(taskId)).toMatchObject({ title: 'Revised', body: 'From Phase A', stage: 'review' })
    expect(catalog.artifacts({ spaceId: 'lab' }).find(a => a.kind === 'json')?.title).toBe('Revised chat')
    expect(catalog.artifacts({ spaceId: 'lab' }).find(a => a.kind === 'transcript')?.metadata).toMatchObject({ status: 'failed', error: 'recording missing' })
    expect(catalog.runs({ spaceId: 'lab' }).map(r => r.status).sort()).toEqual(['failed','succeeded'])
    expect(db.prepare("SELECT title FROM _legacy_tasks WHERE id=?").get(taskId)?.title).toBe('Revised')
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

it('keeps newer v2 content while importing new old-UI records on the next startup', () => {
  withPhaseA((db, catalog) => {
    const edited = catalog.saveMatter({ ...catalog.matter(taskId), title: 'V2 edited', kind: 'design', stage: 'design' })
    db.exec("INSERT INTO tasks(id,title,status,space_id,created_at,updated_at) VALUES ('added','Added in legacy','review','lab',3,4)")
    db.prepare("UPDATE tasks SET title='Earlier' WHERE id=?").run(taskId)
    db.prepare("UPDATE workbench_spaces SET position=5 WHERE id='lab'").run()
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId)).toEqual(edited)
    expect(catalog.matters('lab').map(m => m.title).sort()).toEqual(['Added in legacy', 'V2 edited'])
    expect(db.prepare("SELECT position FROM workbench_spaces_v2 WHERE id='lab'").get()?.position).toBe(5)
    const before = catalog.runs({ spaceId: 'lab' })
    migrateCoreDatabase(db)
    expect(catalog.runs({ spaceId: 'lab' })).toEqual(before)
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(80)
  })
})

it('moves imported steps and artifacts with a legacy task when the old space is removed', () => {
  withPhaseA((db, catalog) => {
    const original = catalog.runs({ spaceId: 'lab' })[0]!
    db.exec("DELETE FROM workbench_spaces WHERE id='lab'; UPDATE tasks SET space_id='default'; UPDATE conversations SET space_id='default'")
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId).spaceId).toBe('default')
    expect(catalog.runs({ spaceId: 'lab' })).toEqual([])
    expect(catalog.runs({ spaceId: 'default' })[0]?.id).toBe(original.id)
    expect(catalog.steps(original.id)[0]?.conversationId).toBe(chatId)
    expect(catalog.artifacts({ spaceId: 'default', runId: original.id })).toHaveLength(1)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

it('keeps v2 bindings in their original space when the legacy task moves to another', () => {
  withPhaseA((db, catalog) => {
    catalog.saveWorkflow(WorkflowDefinition.parse({ id: 'verify', name: 'Verify', spaceId: 'lab', steps: [{ key: 'check', kind: 'gate', title: 'Check', gate: { prompt: 'Ready?' } }] }))
    const rule = TriggerInput.parse({ name: 'Verify lab', workflowId: 'verify', spaceId: 'lab', matterId: taskId, source: { kind: 'manual' } })
    db.prepare("INSERT INTO triggers(id,space_id,name,data_json,created_at,updated_at) VALUES('rule','lab','Verify lab',?,3,3)").run(JSON.stringify(rule))
    db.prepare("UPDATE tasks SET space_id='default', title='Moved', updated_at=3 WHERE id=?").run(taskId)
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId)).toMatchObject({ title: 'Initial', spaceId: 'lab' })
    expect(db.prepare("SELECT json_extract(data_json,'$.matterId') AS matter FROM triggers WHERE id='rule'").get()?.matter).toBe(taskId)
    const [moved] = catalog.matters('default')
    expect(moved).toMatchObject({ title: 'Moved', spaceId: 'default' })
    expect(catalog.runs({ matterId: moved!.id, spaceId: 'default' })).toHaveLength(1)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

it('rolls back the entire v73 delta and archive on a write failure and permits retry', () => {
  withPhaseA((db, catalog) => {
    db.prepare("UPDATE tasks SET title='New',updated_at=9 WHERE id=?").run(taskId)
    db.exec("CREATE TRIGGER refuse_history BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT,'history write interrupted'); END")
    expect(() => migrateCoreDatabase(db)).toThrow('history write interrupted')
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(72)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB '_legacy_*'").all()).toEqual([])
    expect(catalog.matter(taskId).title).toBe('Initial')
    expect(db.prepare('SELECT title FROM tasks').get()?.title).toBe('New')
    db.exec('DROP TRIGGER refuse_history')
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId).title).toBe('New')
    expect(db.prepare('SELECT title FROM _legacy_tasks').get()?.title).toBe('New')
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='tasks'").get()).toBeUndefined()
  })
})

it('materializes linked conversations even if the original task is gone', () => {
  withPhaseA((db, catalog) => {
    db.prepare("UPDATE conversations SET task_id='missing-v18-task' WHERE id=?").run(chatId)
    migrateCoreDatabase(db)
    const restored = catalog.matters('lab').find(row => row.title === 'Original chat')
    expect(restored?.stage).toBe('done')
    expect(restored?.id).not.toBe(taskId)
    const [run] = catalog.runs({ matterId: restored!.id, spaceId: 'lab' })
    expect(catalog.steps(run!.id)[0]?.conversationId).toBe(chatId)
    expect(catalog.artifacts({ runId: run!.id, spaceId: 'lab' })[0]?.title).toBe('Original chat')
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

it('reads an already archived source and leaves the existing archive intact', () => {
  withPhaseA((db, catalog) => {
    db.exec('ALTER TABLE tasks RENAME TO _legacy_tasks')
    db.prepare("UPDATE _legacy_tasks SET title='Partial archive',updated_at=4 WHERE id=?").run(taskId)
    migrateCoreDatabase(db)
    expect(catalog.matter(taskId).title).toBe('Partial archive')
    expect(db.prepare('SELECT id,title FROM _legacy_tasks').all()).toEqual([{ id: taskId, title: 'Partial archive' }])
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='_legacy__legacy_tasks'").get()).toBeUndefined()
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})
