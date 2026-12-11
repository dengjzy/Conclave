import { automationRecords } from './automation-records.mjs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { configuredFile } from './paths.mjs'

import { dagRecords } from './dag-records.mjs'
import { migrateStore, timestamp } from './store-migrations.mjs'
import { knowledgeRecords } from './knowledge-store.mjs'
import { workbenchRecords } from './workbench-records.mjs'
export { TASK_STATUSES, TASK_PRIORITIES } from './store-migrations.mjs'

const patchFields = ['status', 'title', 'priority', 'description', 'feedback', 'project_id', 'project_dir', 'node_id', 'agent',
  'permission_mode', 'model', 'effort', 'use_worktree', 'branch', 'reference_paths_json', 'peer_cli_enabled', 'kind', 'gate_mode']

export function openStore(filename = ':memory:') {
  const db = new DatabaseSync(filename === ':memory:' ? filename : configuredFile(filename, { createParent: true, sqlite: true }))
  try {
    migrateStore(db)
    const insertIntake = db.prepare(`
      INSERT INTO intake_items (external_id, source, title, entry_file)
      VALUES (?, ?, ?, ?) ON CONFLICT(external_id) DO NOTHING
    `)
    const updateIntake = db.prepare(`
      UPDATE intake_items SET status = ?, line_id = ?, error = ? WHERE external_id = ?
    `)
    const selectIntake = db.prepare('SELECT * FROM intake_items WHERE external_id = ?')
    const listIntake = db.prepare('SELECT * FROM intake_items ORDER BY rowid DESC LIMIT 100')
    const insertDelivery = db.prepare(`
      INSERT INTO delivery_receipts (idempotency_key, line_id, origin, target, payload_json)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING
    `)
    const updateDelivery = db.prepare(`
      UPDATE delivery_receipts SET status = ?, receipt_url = ?, result_json = ? WHERE idempotency_key = ?
    `)
    const selectDelivery = db.prepare('SELECT * FROM delivery_receipts WHERE idempotency_key = ?')
    const listDeliveries = db.prepare('SELECT * FROM delivery_receipts ORDER BY rowid DESC LIMIT 100')
    const insertTask = db.prepare(`
      INSERT INTO tasks (id, title, description, status, priority, project_dir, node_id, agent,
                         permission_mode, source, external_id, external_url, project_id, model, effort, use_worktree, branch,
                         reference_paths_json, peer_cli_enabled, kind, gate_mode)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(external_id) DO NOTHING
    `)
    const selectTask = db.prepare('SELECT * FROM tasks WHERE id = ?')
    const selectTaskByLine = db.prepare('SELECT * FROM tasks WHERE line_id = ?')
    const selectTaskByExternal = db.prepare('SELECT * FROM tasks WHERE external_id = ?')
    const listTasks = db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC, rowid DESC')
    const listTasksByStatus = db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY updated_at DESC, rowid DESC')
    const attachTaskLine = db.prepare(`
      UPDATE tasks SET line_id = ?, error = NULL, updated_at = ${timestamp},
        status = CASE WHEN status IN ('backlog', 'todo') THEN 'in_progress' ELSE status END
      WHERE id = ? AND line_id IS NULL
    `)
    const failTaskDispatch = db.prepare(`
      UPDATE tasks SET error = ?, updated_at = ${timestamp} WHERE id = ? AND line_id IS NULL
    `)
    const taskExitMarker = db.prepare(`
      SELECT max(rowid) AS marker, max(occurred_at) AS occurred_at FROM task_exits WHERE task_id = ?
    `)
    const insertTaskExit = db.prepare(`
      INSERT INTO task_exits (task_id, event_key, occurred_at)
      VALUES (?, ?, ?) ON CONFLICT(task_id, event_key) DO NOTHING
    `)
    const applyTaskExit = db.prepare(`
      UPDATE tasks SET line_id = :lineId, status = 'in_review', error = NULL,
        last_commit = coalesce(:lastCommit, last_commit), summary_path = coalesce(:summaryPath, summary_path),
        updated_at = ${timestamp}
      WHERE id = :id AND (line_id IS NULL OR line_id = :lineId) AND status NOT IN ('done', 'archived')
        AND (line_id IS NULL OR status != 'in_review' OR error IS NOT NULL
          OR (:lastCommit IS NOT NULL AND last_commit IS NOT :lastCommit)
          OR (:summaryPath IS NOT NULL AND summary_path IS NOT :summaryPath))
    `)
    const saveTaskFeedback = db.prepare(`
      UPDATE tasks SET feedback = :note, updated_at = ${timestamp},
        status = CASE WHEN status = 'in_review' AND
          (SELECT max(rowid) FROM task_exits WHERE task_id = :id) IS :marker THEN 'in_progress' ELSE status END
      WHERE id = :id
    `)
    function updateTask(id, patch) {
      const fields = patchFields.filter((field) => Object.hasOwn(patch, field))
      if (fields.length) {
        db.prepare(`UPDATE tasks SET ${fields.map((field) => `${field} = ?`).join(', ')}, updated_at = ${timestamp} WHERE id = ?`)
          .run(...fields.map((field) => patch[field]), id)
      }
      return selectTask.get(id)
    }
    return {
      ...workbenchRecords(db),
      ...automationRecords(db),
      ...knowledgeRecords(db),
      ...dagRecords(db),
      claimIntake: (id, source, title, entryFile) => insertIntake.run(id, source, title, entryFile).changes === 1,
      getIntake: (id) => selectIntake.get(id),
      finishIntake: (id, status, lineId = null, error = null) => updateIntake.run(status, lineId, error, id),
      listIntake: () => listIntake.all(),
      claimDelivery: (key, lineId, origin, target, payload) =>
        insertDelivery.run(key, lineId, origin, target, JSON.stringify(payload)).changes === 1,
      getDelivery: (key) => selectDelivery.get(key),
      finishDelivery: (key, status, url, result) => updateDelivery.run(status, url, JSON.stringify(result), key),
      listReceipts: () => listDeliveries.all(),
      createTask({
        title, description = '', status = 'backlog', priority = 'medium', projectDir, nodeId = 'local', agent = null,
        projectId = null, model = null, effort = null, useWorktree = null, branch = null, referencePaths = null,
        peerCliEnabled = null, kind = 'task', gateMode = 'manual',
        permissionMode = 'ask', source = 'manual', externalId = null, externalUrl = null,
      }) {
        const id = randomUUID()
        const result = insertTask.run(id, title, description, status, priority, projectDir, nodeId, agent,
          permissionMode, source, externalId, externalUrl, projectId, model, effort, useWorktree == null ? null : Number(useWorktree),
          branch, referencePaths == null ? null : JSON.stringify(referencePaths), peerCliEnabled == null ? null : Number(peerCliEnabled), kind, gateMode)
        return result.changes ? selectTask.get(id) : selectTaskByExternal.get(externalId)
      },
      getTask: (id) => selectTask.get(id),
      getTaskByLineId: (lineId) => selectTaskByLine.get(lineId),
      getTaskByExternalId: (externalId) => selectTaskByExternal.get(externalId),
      listTasks: (status) => status == null ? listTasks.all() : listTasksByStatus.all(status),
      updateTask,
      patchTaskStatus: (id, status) => updateTask(id, { status }),
      attachTaskLine(id, lineId) {
        attachTaskLine.run(lineId, id)
        return selectTask.get(id)
      },
      failTaskDispatch: (id, error) => failTaskDispatch.run(error, id),
      recordTaskExit({ id, key, occurredAt, lineId, lastCommit, summaryPath }) {
        db.exec('BEGIN IMMEDIATE')
        try {
          const { occurred_at: latest } = taskExitMarker.get(id)
          if ((occurredAt == null || latest == null || occurredAt >= latest) &&
              insertTaskExit.run(id, key, occurredAt).changes) {
            applyTaskExit.run({ id, lineId, lastCommit, summaryPath })
          }
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return selectTask.get(id)
      },
      taskExitMarker: (id) => taskExitMarker.get(id).marker,
      saveTaskFeedback(id, note, marker) {
        saveTaskFeedback.run({ id, note, marker })
        return selectTask.get(id)
      },
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}
