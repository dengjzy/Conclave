import { DatabaseSync } from 'node:sqlite'
import { expect } from 'vitest'
import { MIGRATIONS, migrateCoreDatabase } from '../src/core-database'
import { applyLegacyMigrations } from '../src/legacy-database'
import { HistoricalWorkbenchRows } from './historical-workbench-rows'

export function upgradeFrom(version: number, table: string): string[] {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('PRAGMA foreign_keys=ON')
    applyLegacyMigrations(db, MIGRATIONS.slice(0, version))
    const id = 'bc3c0e51-f2af-4d85-8165-9633c010151d'
    db.prepare(
      "INSERT INTO tasks (id,title,details,status,created_at,updated_at) VALUES (?,'Owner','Details','pending',3,7)"
    ).run(id)
    migrateCoreDatabase(db)
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(82)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT title,details,created_at,updated_at FROM _legacy_tasks WHERE id=?').get(id)).toEqual({
      title: 'Owner',
      details: 'Details',
      created_at: 3,
      updated_at: 7
    })
    const catalog = new HistoricalWorkbenchRows(db)
    expect(catalog.matter(id)).toMatchObject({
      title: 'Owner',
      body: 'Details',
      stage: 'pending',
      createdAt: 3,
      updatedAt: 7
    })
    migrateCoreDatabase(db)
    expect(catalog.matters('default').map((matter) => matter.id)).toEqual([id])
    return db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(table)
      .map((row) => String(row.name))
  } finally {
    db.close()
  }
}

export function checkArchiveTable(name: string, archived: boolean): string[] {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 72)
    const table = (name: string) =>
      db.prepare("SELECT rootpage FROM sqlite_schema WHERE type='table' AND name=?").get(name)
    const columns = (name: string) =>
      db.prepare('SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info(?) ORDER BY cid').all(name)
    const indexes = (name: string) =>
      db
        .prepare(
          `SELECT "unique",origin,partial FROM pragma_index_list(?) WHERE name != 'idx_step_runs_conversation' ORDER BY seq`
        )
        .all(name)
    // Some development builds had these tables even though no released migration created them.
    if (!table(name) && ['squad_work', 'todos'].includes(name))
      db.exec('CREATE TABLE ' + name + '(id TEXT PRIMARY KEY,data TEXT)')
    const original = table(name)
    const schema = columns(name)
    const keys = indexes(name)
    const rows = db.prepare('SELECT * FROM ' + name).all()
    expect(original).toBeDefined()
    migrateCoreDatabase(db)
    const destination = archived ? '_legacy_' + name : name
    expect(table(destination)).toEqual(original)
    expect(table(archived ? name : '_legacy_' + name)).toBeUndefined()
    const addedColumn = name === 'terminals' ? 'space_id' : name === 'conversations' ? 'line_metadata'
      : name === 'conversation_stages' ? 'context_receipt_json' : null
    const expectedColumns = addedColumn
      ? [...schema, { name: addedColumn, type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 }]
      : schema
    if (name === 'terminals') expectedColumns.push({ name: 'maintenance', type: 'INTEGER', notnull: 1, dflt_value: '0', pk: 0 })
    expect(columns(destination)).toEqual(expectedColumns)
    expect(indexes(destination)).toEqual(keys)
    if (name === 'step_runs') {
      expect(db.prepare("SELECT name FROM pragma_index_info('idx_step_runs_conversation')").all()).toEqual([
        { name: 'conversation_id' }
      ])
    }
    expect(db.prepare('SELECT * FROM ' + destination).all()).toEqual(rows)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    migrateCoreDatabase(db)
    expect(table(destination)).toEqual(original)
    return expectedColumns.map((row) => String(row.name))
  } finally {
    db.close()
  }
}
