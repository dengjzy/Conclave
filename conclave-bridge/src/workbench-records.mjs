import { randomUUID } from 'node:crypto'
import { HttpError } from './http.mjs'
import { timestamp, transaction } from './store-migrations.mjs'

export function workbenchRecords(db) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?')
  const run = db.prepare('SELECT * FROM task_runs WHERE id = ?')
  const runByLine = db.prepare('SELECT * FROM task_runs WHERE line_id = ?')
  const inbox = db.prepare('SELECT * FROM inbox_events WHERE id = ?')
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?')
  const insertInbox = db.prepare(`
    INSERT INTO inbox_events (id,event_key,kind,task_id,run_id,title,payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(event_key) DO NOTHING
  `)
  function addInbox({ key, kind, taskId = null, runId = null, title, payload = {} }) {
    const id = randomUUID()
    const { changes } = insertInbox.run(id, key, kind, taskId, runId, title, JSON.stringify(payload))
    if (changes && ['run_failed', 'needs_approval', 'needs_question'].includes(kind)) {
      db.prepare("UPDATE inbox_events SET state = 'inbox', snooze_until = NULL WHERE task_id = ? AND state = 'snoozed'").run(taskId)
    }
    return changes ? inbox.get(id) : db.prepare('SELECT * FROM inbox_events WHERE event_key = ?').get(key)
  }

  function changeInbox(id, action, snoozeUntil) {
    if (action === 'read' || action === 'unread') {
      db.prepare('UPDATE inbox_events SET is_read = ? WHERE id = ?').run(Number(action === 'read'), id)
    } else {
      const states = { archive: 'archived', restore: 'inbox', snooze: 'snoozed' }
      if (!Object.hasOwn(states, action)) throw new HttpError(400, 'Unknown inbox action')
      const until = action === 'snooze' ? (snoozeUntil ?? Date.now() + 3600000) : null
      if (until !== null && !Number.isSafeInteger(until)) throw new HttpError(400, 'Invalid snooze time')
      db.prepare('UPDATE inbox_events SET state = ?, snooze_until = ? WHERE id = ?').run(states[action], until, id)
    }
    const row = inbox.get(id)
    if (!row) throw new HttpError(404, 'Inbox event not found')
    return row
  }

  function createRun({ taskId, lineId, role = 'implement', nodeId, agent, model, workspacePath }) {
    return transaction(db, () => {
      const current = task.get(taskId)
      if (!current) throw new HttpError(404, 'Task not found')
      const existing = runByLine.get(lineId)
      if (existing) {
        if (existing.task_id !== taskId || existing.role !== role) throw new HttpError(409, 'Line belongs to another run')
        return existing
      }
      const id = randomUUID()
      db.prepare(`INSERT INTO task_runs (id, task_id, line_id, role, node_id, agent, model, workspace_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, taskId, lineId, role, nodeId ?? current.node_id,
        agent ?? current.agent, model ?? current.model, workspacePath ?? current.project_dir)
      if (role === 'implement') {
        db.prepare(`UPDATE tasks SET line_id = ?, status = CASE WHEN status IN ('done','archived') THEN status ELSE 'in_progress' END,
          updated_at = ${timestamp}, error = NULL WHERE id = ?`).run(lineId, taskId)
      }
      return run.get(id)
    })
  }

  function settleRun(id, { turnKey, error, workspacePath = null, model = null, summaryPath = null, outputsDir = null, commitFrom = null, commitTo = null, usage = null }) {
    return transaction(db, () => {
      const current = run.get(id)
      if (!current || (current.turn_key === turnKey && ['completed','failed'].includes(current.status))) return false
      const status = error ? 'failed' : 'completed'
      db.prepare(`UPDATE task_runs SET status = ?, turn_key = ?, error = ?, doing_json = NULL,
        summary_path = coalesce(?,summary_path), outputs_dir = coalesce(?,outputs_dir),
        commit_from = coalesce(?,commit_from), commit_to = coalesce(?,commit_to), usage_json = coalesce(?,usage_json),
        workspace_path = coalesce(?,workspace_path), model = coalesce(?,model), completed_at = ${timestamp} WHERE id = ?`)
        .run(status, turnKey, error ?? null, summaryPath, outputsDir, commitFrom, commitTo,
          usage == null ? null : JSON.stringify(usage), workspacePath ?? null, model ?? null, id)
      const card = task.get(current.task_id)
      if (current.role === 'implement' && card.line_id === current.line_id && !['done', 'archived'].includes(card.status)) {
        db.prepare(`UPDATE tasks SET status = ?, error = ?, last_commit = coalesce(?,last_commit),
          summary_path = coalesce(?,summary_path), updated_at = ${timestamp} WHERE id = ?`)
          .run(error ? 'blocked' : 'in_review', error ?? null, commitTo, summaryPath, card.id)
      }
      addInbox({ key: `${id}:${turnKey}:${status}`, runId: id, taskId: card.id,
        kind: error ? 'run_failed' : current.role === 'implement' ? 'in_review' : `${current.role}_completed`,
        title: card.title, payload: { lineId: current.line_id, role: current.role, error, summaryPath, commitFrom, commitTo } })
      return true
    })
  }

  function updateProject(id, patch) {
    const fields = Object.entries({ name: patch.name, project_dir: patch.projectDir, node_id: patch.nodeId })
      .filter(([,value]) => value !== undefined)
    if (fields.length) db.prepare(`UPDATE projects SET ${fields.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...fields.map(([,value]) => value), id)
    return project.get(id)
  }

  return {
    createProject({ name, projectDir, nodeId = 'local' }) {
      const id = randomUUID()
      db.prepare('INSERT INTO projects (id,name,project_dir,node_id) VALUES (?, ?, ?, ?)').run(id, name, projectDir, nodeId)
      return project.get(id)
    },
    updateProject, getProject: (id) => project.get(id),
    listProjects: () => db.prepare('SELECT * FROM projects ORDER BY name,id').all(),
    deleteProject: (id) => Boolean(db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes),
    createRun, getRun: (id) => run.get(id), getRunByLineId: (lineId) => runByLine.get(lineId),
    listRuns: (taskId) => db.prepare('SELECT * FROM task_runs WHERE task_id = ? ORDER BY rowid').all(taskId),
    addInbox, getInboxByKey: (key) => db.prepare('SELECT * FROM inbox_events WHERE event_key = ?').get(key), getInbox: (id) => inbox.get(id),
    listInbox: (view = 'inbox') => db.prepare('SELECT * FROM inbox_events WHERE state = ? ORDER BY rowid DESC').all(view),
    changeInbox, bulkInbox: (ids, action, until) => transaction(db, () => ids.map((id) => changeInbox(id, action, until))),
    wakeSnoozed: (now = Date.now()) => db.prepare(`UPDATE inbox_events SET state = 'inbox', snooze_until = NULL
      WHERE state = 'snoozed' AND snooze_until <= ?`).run(now).changes,
    setRunActivity(id, status, doing, workspacePath, model) {
      const activity = doing ? JSON.stringify(doing) : null
      const result = db.prepare(`UPDATE task_runs SET status = ?, doing_json = ?, workspace_path = coalesce(?, workspace_path),
        model = coalesce(?,model), completed_at = NULL, error = NULL WHERE id = ? AND
        (status != ? OR doing_json IS NOT ? OR (workspace_path IS NOT ? AND ? IS NOT NULL) OR (model IS NOT ? AND ? IS NOT NULL))`)
        .run(status, activity, workspacePath ?? null, model ?? null, id, status, activity, workspacePath ?? null,
          workspacePath ?? null, model ?? null, model ?? null)
      return Boolean(result.changes)
    },
    resumeRun(lineId) {
      db.prepare("UPDATE task_runs SET status = 'queued', completed_at = NULL WHERE line_id = ?").run(lineId)
    },
    settleRun,
  }
}
