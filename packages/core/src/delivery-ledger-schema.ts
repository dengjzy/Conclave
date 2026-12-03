import type { DatabaseSync } from 'node:sqlite'

export function migrateDeliveryLedger(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_targets (
    space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
    id TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY(space_id,id)
  );
  CREATE TABLE IF NOT EXISTS delivery_records (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id),
    matter_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, correlation_id TEXT NOT NULL UNIQUE,
    updated_at INTEGER NOT NULL, data_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS delivery_space_matter ON delivery_records(space_id,matter_id,updated_at);
  CREATE TABLE IF NOT EXISTS delivery_review_materials (
    space_id TEXT NOT NULL, matter_id TEXT NOT NULL, material_id TEXT NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY(space_id,matter_id,material_id),
    FOREIGN KEY(matter_id,space_id) REFERENCES matters(id,space_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS delivery_inbound_events (
    space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, event_id TEXT NOT NULL, matter_id TEXT NOT NULL,
    PRIMARY KEY(space_id,source_id,event_id)
  );`)
}
