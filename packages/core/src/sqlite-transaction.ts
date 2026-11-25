import { DatabaseSync } from 'node:sqlite'

const transactionDepth = new WeakMap<DatabaseSync, number>()

export function openSharedDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  return db
}

// Runs `fn` atomically on `db`, nesting cleanly via SAVEPOINT when already inside a transaction.
export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = transactionDepth.get(db) ?? 0
  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE')
    transactionDepth.set(db, 1)
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore secondary rollback errors when the connection is already aborted.
      }
      throw error
    } finally {
      transactionDepth.delete(db)
    }
  }

  const nextDepth = depth + 1
  const savepoint = `conclave_sp_${nextDepth}`
  db.exec(`SAVEPOINT ${savepoint}`)
  transactionDepth.set(db, nextDepth)
  try {
    const result = fn()
    db.exec(`RELEASE SAVEPOINT ${savepoint}`)
    return result
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`)
      db.exec(`RELEASE SAVEPOINT ${savepoint}`)
    } catch {
      // Ignore secondary savepoint cleanup errors.
    }
    throw error
  } finally {
    transactionDepth.set(db, depth)
  }
}
