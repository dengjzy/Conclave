import { migrateDag } from './dag-records.mjs'
import { migrateKnowledge } from './knowledge-store.mjs'
import { migrateAutomation } from './automation-records.mjs'
import { randomUUID } from 'node:crypto'

export const TASK_STATUSES = Object.freeze(['backlog', 'todo', 'blocked', 'in_progress', 'in_review', 'done', 'archived'])
export const TASK_PRIORITIES = Object.freeze(['low', 'medium', 'high'])
export const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

export function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function migrateWorkbench(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intake_items (
      external_id TEXT PRIMARY KEY NOT NULL,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      entry_file TEXT NOT NULL,
      line_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS delivery_receipts (
      idempotency_key TEXT PRIMARY KEY NOT NULL,
      line_id TEXT NOT NULL,
      origin TEXT,
      target TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      receipt_url TEXT,
      payload_json TEXT NOT NULL,
      result_json TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, project_dir TEXT NOT NULL,
      node_id TEXT NOT NULL DEFAULT 'local', UNIQUE (node_id, project_dir)
    ) STRICT;
    CREATE TABLE tasks_new (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'backlog' CHECK (status IN ('${TASK_STATUSES.join("', '")}')),
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('${TASK_PRIORITIES.join("', '")}')),
      project_dir TEXT NOT NULL,
      node_id TEXT NOT NULL DEFAULT 'local',
      agent TEXT,
      permission_mode TEXT NOT NULL DEFAULT 'ask',
      line_id TEXT UNIQUE,
      source TEXT NOT NULL DEFAULT 'manual',
      external_id TEXT UNIQUE,
      external_url TEXT,
      summary_path TEXT,
      last_commit TEXT,
      feedback TEXT,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      model TEXT,
      effort TEXT,
      use_worktree INTEGER CHECK (use_worktree IN (0, 1)),
      branch TEXT,
      reference_paths_json TEXT,
      peer_cli_enabled INTEGER CHECK (peer_cli_enabled IN (0, 1)),
      kind TEXT NOT NULL DEFAULT 'task',
      gate_mode TEXT NOT NULL DEFAULT 'manual' CHECK (gate_mode IN ('manual', 'auto')),
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (${timestamp}),
      updated_at TEXT NOT NULL DEFAULT (${timestamp})
    ) STRICT;
  `)
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'").get()) {
    const columns = 'id,title,description,status,priority,project_dir,node_id,agent,permission_mode,line_id,' +
      'source,external_id,external_url,summary_path,last_commit,feedback,error,created_at,updated_at'
    db.exec(`INSERT INTO tasks_new (${columns}) SELECT ${columns} FROM tasks ORDER BY rowid; DROP TABLE tasks;`)
  }
  db.exec(`
    ALTER TABLE tasks_new RENAME TO tasks;
    CREATE INDEX tasks_by_status ON tasks(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS task_exits (
      task_id TEXT NOT NULL REFERENCES tasks(id), event_key TEXT NOT NULL, occurred_at INTEGER,
      UNIQUE(task_id, event_key)
    ) STRICT;
    CREATE TABLE task_runs (
      id TEXT PRIMARY KEY NOT NULL,
      task_id TEXT NOT NULL REFERENCES tasks(id),
      line_id TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL, node_id TEXT NOT NULL, agent TEXT, model TEXT,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','awaiting','completed','failed')),
      workspace_path TEXT, summary_path TEXT, outputs_dir TEXT, commit_from TEXT, commit_to TEXT,
      usage_json TEXT, doing_json TEXT, error TEXT, turn_key TEXT,
      started_at TEXT NOT NULL DEFAULT (${timestamp}), completed_at TEXT
    ) STRICT;
    CREATE INDEX task_runs_by_task ON task_runs(task_id);
    CREATE TABLE inbox_events (
      id TEXT PRIMARY KEY NOT NULL, event_key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
      task_id TEXT REFERENCES tasks(id), run_id TEXT REFERENCES task_runs(id), title TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}', is_read INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'inbox' CHECK(state IN ('inbox','archived','snoozed')),
      snooze_until INTEGER, created_at TEXT NOT NULL DEFAULT (${timestamp})
    ) STRICT;
    CREATE INDEX inbox_by_state ON inbox_events(state, created_at DESC);
  `)
  const insert = db.prepare(`
    INSERT INTO task_runs (id,task_id,line_id,role,node_id,agent,status,workspace_path,summary_path,commit_to,started_at,completed_at)
    VALUES (?, ?, ?, 'implement', ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const task of db.prepare('SELECT * FROM tasks WHERE line_id IS NOT NULL').iterate()) {
    const complete = ['in_review', 'done', 'archived'].includes(task.status)
    insert.run(randomUUID(), task.id, task.line_id, task.node_id, task.agent, complete ? 'completed' : 'queued',
      task.project_dir, task.summary_path, task.last_commit, task.created_at, complete ? task.updated_at : null)
  }
}

const migrations = [migrateWorkbench, migrateDag, migrateKnowledge, migrateAutomation]

export function migrateStore(db) {
  // The first migration replaces the status CHECK on tasks while preserving task_exits references.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF;')
  transaction(db, () => {
    const { user_version: version } = db.prepare('PRAGMA user_version').get()
    if (version > migrations.length) throw new Error('Bridge database was created by a newer version')
    for (let i = version; i < migrations.length; i++) {
      migrations[i](db)
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Bridge migration would leave invalid references')
      db.exec(`PRAGMA user_version = ${i + 1}`)
    }
  })
  db.exec('PRAGMA foreign_keys = ON')
}
