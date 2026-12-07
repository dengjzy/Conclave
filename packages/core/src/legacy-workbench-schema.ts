// Historical migrations only. No services read or write these tables at runtime.
export const WORKSPACE_PANES_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_panes (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE, tab_id TEXT NOT NULL,
  revision INTEGER NOT NULL, state_json TEXT NOT NULL, PRIMARY KEY(space_id,tab_id)
);
CREATE TABLE IF NOT EXISTS workspace_room_messages (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE, tab_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY, matter_id TEXT REFERENCES matters(id) ON DELETE SET NULL, data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workspace_room_stream ON workspace_room_messages(space_id,tab_id);
`

export const INTAKE_SCHEMA = `CREATE TABLE IF NOT EXISTS intake_sources (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  config TEXT NOT NULL, revision INTEGER NOT NULL, cursor TEXT, checked_at INTEGER, error TEXT, key_hash TEXT
);`
