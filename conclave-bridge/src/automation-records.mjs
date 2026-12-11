import { randomUUID } from 'node:crypto'
import { transaction } from './store-migrations.mjs'

export function migrateAutomation(db) {
  db.exec(`
    ALTER TABLE projects ADD COLUMN external_sync_since INTEGER;
    CREATE TABLE autopilots (
      id TEXT PRIMARY KEY, config_json TEXT NOT NULL, enabled INTEGER NOT NULL,
      consecutive_failures INTEGER NOT NULL DEFAULT 0, last_error TEXT,
      deleted INTEGER NOT NULL DEFAULT 0, reset_after INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE autopilot_runs (
      occurrence TEXT PRIMARY KEY, autopilot_id TEXT NOT NULL REFERENCES autopilots(id),
      status TEXT NOT NULL, lease_id TEXT, lease_until INTEGER, line_id TEXT, task_id TEXT, error TEXT
    ) STRICT;
    CREATE INDEX autopilot_runs_by_job ON autopilot_runs(autopilot_id);
    CREATE INDEX autopilot_runs_pending ON autopilot_runs(status);
  `)
}

function unpack(row) {
  return (
    row && {
      ...JSON.parse(row.config_json),
      enabled: Boolean(row.enabled),
      consecutiveFailures: row.consecutive_failures,
      lastError: row.last_error,
    }
  )
}

export function automationRecords(db) {
  const lookup = db.prepare('SELECT * FROM autopilots WHERE id = ? AND deleted = 0')
  const occurrence = db.prepare('SELECT * FROM autopilot_runs WHERE occurrence = ?')
  const insert = db.prepare(`INSERT INTO autopilots(id,config_json,enabled) VALUES(?,?,?)
    ON CONFLICT(id) DO NOTHING`)
  const save = db.prepare(`INSERT INTO autopilots(id,config_json,enabled) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
    config_json = excluded.config_json, enabled = excluded.enabled, deleted = 0,
    consecutive_failures = CASE WHEN excluded.enabled AND NOT autopilots.enabled THEN 0 ELSE consecutive_failures END,
    last_error = CASE WHEN excluded.enabled AND NOT autopilots.enabled THEN NULL ELSE last_error END,
    reset_after = CASE WHEN excluded.enabled AND NOT autopilots.enabled THEN
      (SELECT coalesce(max(rowid),0) FROM autopilot_runs WHERE autopilot_id = excluded.id) ELSE reset_after END`)
  return {
    setExternalSync: (id, enabled, since) => {
      db.prepare(
        `UPDATE projects SET external_sync_since = CASE WHEN ? THEN coalesce(external_sync_since, ?) ELSE NULL END
        WHERE id = ?`,
      ).run(Number(enabled), since, id)
    },
    listAutopilots: () => db.prepare('SELECT * FROM autopilots WHERE deleted = 0 ORDER BY id').all().map(unpack),
    getAutopilot: (id) => unpack(lookup.get(id)),
    saveAutopilot(job, importOnly = false) {
      const { consecutiveFailures, lastError, ...config } = job
      const statement = importOnly ? insert : save
      statement.run(job.id, JSON.stringify(config), Number(job.enabled !== false))
      return unpack(lookup.get(job.id))
    },
    deleteAutopilot(id) {
      // Keep a tombstone so a deleted legacy bridge.json job cannot reappear on restart.
      db.prepare('UPDATE autopilots SET deleted = 1, enabled = 0 WHERE id = ?').run(id)
    },
    claimAutopilot(id, key, now) {
      const lease = randomUUID()
      const claimed = db
        .prepare(
          `INSERT INTO autopilot_runs(occurrence,autopilot_id,status,lease_id,lease_until)
        VALUES(?,?,'dispatching',?,?) ON CONFLICT(occurrence) DO UPDATE SET
        lease_id = excluded.lease_id, lease_until = excluded.lease_until
        WHERE autopilot_runs.status = 'dispatching' AND autopilot_runs.lease_until <= ?`,
        )
        .run(key, id, lease, now + 60000, now)
      return claimed.changes ? lease : null
    },
    recordDispatched(key, lease, lineId, taskId) {
      db.prepare(
        `UPDATE autopilot_runs SET status = 'running', line_id = ?, task_id = ?, lease_id = NULL,
        lease_until = NULL WHERE occurrence = ? AND lease_id = ?`,
      ).run(lineId, taskId ?? null, key, lease)
    },
    getOccurrence: (key) => occurrence.get(key),
    pendingOccurrences: () =>
      db
        .prepare(
          `SELECT r.* FROM autopilot_runs r JOIN autopilots a ON a.id = r.autopilot_id
      WHERE a.deleted = 0 AND r.status IN ('dispatching','running') ORDER BY r.rowid`,
        )
        .all(),
    settleAutopilot(key, error, lease = null) {
      return transaction(db, () => {
        const entry = occurrence.get(key)
        if (!entry || !['dispatching', 'running'].includes(entry.status) || entry.lease_id !== lease) return
        const job = unpack(lookup.get(entry.autopilot_id))
        if (!job) return
        db.prepare(
          `UPDATE autopilot_runs SET status = ?, error = ?, lease_id = NULL, lease_until = NULL
          WHERE occurrence = ?`,
        ).run(error ? 'failed' : 'completed', error, key)
        // Completion callbacks can arrive out of order. Count failures in dispatch order.
        const { failures, latest_error: latestError } = db
          .prepare(
            `
          SELECT count(*) AS failures, (SELECT error FROM autopilot_runs WHERE autopilot_id = :job
            AND status = 'failed' ORDER BY rowid DESC LIMIT 1) AS latest_error
          FROM autopilot_runs WHERE autopilot_id = :job AND status = 'failed' AND rowid > max(
            (SELECT reset_after FROM autopilots WHERE id = :job),
            coalesce((SELECT max(rowid) FROM autopilot_runs WHERE autopilot_id = :job AND status = 'completed'), 0))
        `,
          )
          .get({ job: job.id })
        const tripped = Boolean(job.enabled && failures >= job.failureLimit)
        db.prepare('UPDATE autopilots SET consecutive_failures = ?, last_error = ?, enabled = ? WHERE id = ?').run(
          failures,
          failures ? latestError : null,
          Number(job.enabled && !tripped),
          job.id,
        )
        if (tripped) {
          db.prepare(
            `INSERT INTO inbox_events(id,event_key,kind,title,payload_json) VALUES(?,?,'autopilot_disabled',?,?)`,
          ).run(
            randomUUID(),
            `autopilot-disabled:${key}`,
            job.title,
            JSON.stringify({ jobId: job.id, error: latestError, failures }),
          )
        }
      })
    },
  }
}
