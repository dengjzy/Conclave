import { DatabaseSync } from 'node:sqlite'

export function openStore(filename = ':memory:') {
  const db = new DatabaseSync(filename)
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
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
    `)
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
    return {
      claimIntake: (id, source, title, entryFile) => insertIntake.run(id, source, title, entryFile).changes === 1,
      getIntake: (id) => selectIntake.get(id),
      finishIntake: (id, status, lineId = null, error = null) => updateIntake.run(status, lineId, error, id),
      listIntake: () => listIntake.all(),
      claimDelivery: (key, lineId, origin, target, payload) =>
        insertDelivery.run(key, lineId, origin, target, JSON.stringify(payload)).changes === 1,
      getDelivery: (key) => selectDelivery.get(key),
      finishDelivery: (key, status, url, result) => updateDelivery.run(status, url, JSON.stringify(result), key),
      listReceipts: () => listDeliveries.all(),
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}
