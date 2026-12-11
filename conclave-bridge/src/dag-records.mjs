import { randomUUID } from 'node:crypto'
import { timestamp, transaction } from './store-migrations.mjs'

const definitions = [
  [
    'parallel-development',
    '1+N+1 并行开发与汇总',
    [
      ['Plan', 0, 'manual'],
      ['Implement A', 1, 'auto'],
      ['Implement B', 1, 'auto'],
      ['Integrate', 2, 'manual'],
    ],
  ],
  [
    'model-review',
    '多模型方案评审',
    [
      ['Proposal', 0, 'manual'],
      ['Council review', 1, 'auto'],
      ['Decision', 2, 'manual'],
    ],
  ],
  [
    'delivery',
    '标准开发交付流',
    [
      ['Design', 0, 'manual'],
      ['Implement', 1, 'auto'],
      ['Verify', 2, 'auto'],
      ['Deliver', 3, 'manual'],
    ],
  ],
]
export function migrateDag(db) {
  db.exec(`
    ALTER TABLE tasks ADD COLUMN parent_id TEXT REFERENCES tasks(id);
    ALTER TABLE tasks ADD COLUMN stage INTEGER CHECK (stage IS NULL OR stage >= 0);
    ALTER TABLE tasks ADD COLUMN layout_x REAL;
    ALTER TABLE tasks ADD COLUMN layout_y REAL;
    ALTER TABLE tasks ADD COLUMN council_config_json TEXT;
    ALTER TABLE tasks ADD COLUMN checkpoint_json TEXT;
    ALTER TABLE tasks ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tasks ADD COLUMN gate_released INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX children_by_parent ON tasks(parent_id, stage);
    CREATE TABLE task_edges(from_id TEXT NOT NULL REFERENCES tasks(id),to_id TEXT NOT NULL REFERENCES tasks(id),
      PRIMARY KEY(from_id,to_id),CHECK(from_id != to_id)) STRICT;
    CREATE TABLE dag_templates(id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,definition_json TEXT NOT NULL) STRICT;
  `)
  const insert = db.prepare('INSERT INTO dag_templates VALUES (?,?,?)')
  for (const [id, name, rows] of definitions) {
    const nodes = rows.map(([title, stage, gateMode], index) => ({
      title,
      stage,
      gateMode,
      layoutX: stage * 240,
      layoutY: rows.slice(0, index).filter((row) => row[1] === stage).length * 120,
      ...(id === 'model-review' &&
        stage === 1 && {
          councilConfig: { mode: 'debate', rounds: 2, members: [{ agent: 'claude' }, { agent: 'codex' }] },
        }),
    }))
    insert.run(id, name, JSON.stringify({ nodes, edges: [] }))
  }
}

const taskColumns = [
  'parent_id',
  'stage',
  'layout_x',
  'layout_y',
  'council_config_json',
  'checkpoint_json',
  'gate_released',
  'generation',
  'status',
  'error',
  'summary_path',
  'line_id',
  'last_commit',
  'feedback',
  'gate_mode',
]

export function dagRecords(db) {
  const childTasks = db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY rowid')
  const edges = db.prepare(
    'SELECT e.* FROM task_edges e JOIN tasks t ON t.id=e.from_id WHERE t.parent_id = ?',
  )
  const template = db.prepare('SELECT * FROM dag_templates WHERE id=?')
  const task = db.prepare('SELECT * FROM tasks WHERE id=?')
  return {
    inboxByKey: (key) => db.prepare('SELECT id FROM inbox_events WHERE event_key=?').get(key),
    dagTransaction: (fn) => transaction(db, fn),
    childTasks: (id) => childTasks.all(id),
    dagEdges: (id) => edges.all(id),
    putEdge: (from, to) =>
      db.prepare('INSERT INTO task_edges VALUES (?,?) ON CONFLICT DO NOTHING').run(from, to),
    deleteEdge: (from, to) => db.prepare('DELETE FROM task_edges WHERE from_id=? AND to_id=?').run(from, to),
    updateDagTask(id, fields) {
      const keys = taskColumns.filter((key) => Object.hasOwn(fields, key))
      if (keys.length)
        db.prepare(
          `UPDATE tasks SET ${keys.map((key) => key + '=?').join(',')},updated_at=${timestamp} WHERE id=?`,
        ).run(...keys.map((key) => fields[key]), id)
      return task.get(id)
    },
    listTemplates: () => db.prepare('SELECT * FROM dag_templates ORDER BY rowid').all(),
    getTemplate: (id) => template.get(id),
    saveTemplate(name, definition, id = randomUUID()) {
      db.prepare(
        `INSERT INTO dag_templates VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
        SET name=excluded.name, definition_json=excluded.definition_json`,
      ).run(id, name, JSON.stringify(definition))
      return template.get(id)
    },
  }
}
