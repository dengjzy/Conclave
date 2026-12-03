export const TOOLKIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS external_apps (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  id TEXT NOT NULL, spec TEXT NOT NULL, PRIMARY KEY(space_id,id)
);
CREATE TABLE IF NOT EXISTS toolkit_bundles (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  id TEXT NOT NULL, spec TEXT NOT NULL, PRIMARY KEY(space_id,id)
);
CREATE TABLE IF NOT EXISTS toolkit_mounts (
  space_id TEXT NOT NULL, bundle_id TEXT NOT NULL, tab_id TEXT NOT NULL, enabled INTEGER NOT NULL,
  PRIMARY KEY(space_id,bundle_id,tab_id),
  FOREIGN KEY(space_id,bundle_id) REFERENCES toolkit_bundles(space_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS toolkit_activity (
  space_id TEXT PRIMARY KEY REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE, tab_id TEXT NOT NULL,
  matter_id TEXT REFERENCES matters(id) ON DELETE CASCADE, recipe_id TEXT
);
CREATE TABLE IF NOT EXISTS external_app_watch (
  space_id TEXT NOT NULL, app_id TEXT NOT NULL, tab_id TEXT NOT NULL, matter_id TEXT REFERENCES matters(id) ON DELETE CASCADE,
  PRIMARY KEY(space_id,app_id), FOREIGN KEY(space_id,app_id) REFERENCES external_apps(space_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS external_app_outputs (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL, node_id TEXT NOT NULL, resource_id TEXT NOT NULL, relative_path TEXT NOT NULL, revision INTEGER NOT NULL,
  tab_id TEXT NOT NULL, matter_id TEXT REFERENCES matters(id) ON DELETE CASCADE, digest TEXT NOT NULL, spec TEXT NOT NULL,
  UNIQUE(space_id,app_id,node_id,resource_id,relative_path,revision)
);
CREATE INDEX IF NOT EXISTS idx_app_outputs_owner ON external_app_outputs(space_id,tab_id,matter_id);
CREATE TABLE IF NOT EXISTS pending_tool_selection (
  route_id TEXT PRIMARY KEY REFERENCES federated_routes(id) ON DELETE CASCADE, selection TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_tool_selection (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, selection TEXT NOT NULL
);`
