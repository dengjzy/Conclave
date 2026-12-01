export const WORKFLOW_SCHEMA = `CREATE TABLE resources (
  id TEXT PRIMARY KEY,
  space_id TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  node_id TEXT NOT NULL DEFAULT 'local',
  uri_or_path TEXT NOT NULL,
  default_access TEXT NOT NULL,
  connector_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_resources_space ON resources(space_id);

CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  transport_json TEXT NOT NULL,
  lease_mode TEXT NOT NULL DEFAULT 'shared',
  max_concurrency INTEGER NOT NULL DEFAULT 4,
  supports_agent_host INTEGER NOT NULL DEFAULT 0,
  allowed_spaces_json TEXT,
  shared_mount_root TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  mcp_services_json TEXT NOT NULL DEFAULT '[]',
  idle_probe_json TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE node_leases (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
  run_id TEXT NOT NULL,
  step_run_id TEXT NOT NULL,
  holder_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- active | unverified | released
  acquired_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER,
  verify_note TEXT
);
CREATE INDEX idx_node_leases_open ON node_leases(node_id, status) WHERE released_at IS NULL;

CREATE TABLE workbench_spaces_v2 (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE matters (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'item',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL,
  triage INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(id, space_id)
);
CREATE INDEX idx_matters_space_stage ON matters(space_id, stage, archived_at);

CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  space_id TEXT,
  name TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE work_runs (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  matter_id TEXT,
  workflow_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  trigger_id TEXT,
  status TEXT NOT NULL,
  current_step_key TEXT,
  max_hops INTEGER NOT NULL DEFAULT 12,
  hops_used INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(id, space_id),
  FOREIGN KEY (matter_id, space_id) REFERENCES matters(id, space_id) ON DELETE RESTRICT
);
CREATE INDEX idx_work_runs_matter ON work_runs(matter_id, created_at DESC);
CREATE INDEX idx_work_runs_status ON work_runs(status);

CREATE TABLE step_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  lane_key TEXT,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  peer_id TEXT,
  peer_state TEXT,
  host_node_id TEXT NOT NULL,
  lease_node_ids_json TEXT NOT NULL DEFAULT '[]',
  conversation_id TEXT,
  external_run_id TEXT,
  worker_instance_id TEXT,
  node_verification_pending INTEGER NOT NULL DEFAULT 0,
  human_pending INTEGER NOT NULL DEFAULT 0,
  input_digests_json TEXT NOT NULL DEFAULT '{}',
  approved_gate_digests_json TEXT NOT NULL DEFAULT '{}',
  exit_code INTEGER,
  output_summary TEXT,
  error TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  UNIQUE(id, run_id, space_id),
  FOREIGN KEY (run_id, space_id) REFERENCES work_runs(id, space_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_step_runs_serial_unique
  ON step_runs(run_id, step_key, attempt) WHERE lane_key IS NULL;
CREATE UNIQUE INDEX idx_step_runs_lane_unique
  ON step_runs(run_id, step_key, lane_key, attempt) WHERE lane_key IS NOT NULL;
CREATE UNIQUE INDEX idx_step_runs_serial_active
  ON step_runs(run_id, step_key)
  WHERE lane_key IS NULL AND status NOT IN ('succeeded', 'failed', 'cancelled');
CREATE UNIQUE INDEX idx_step_runs_lane_active
  ON step_runs(run_id, step_key, lane_key)
  WHERE lane_key IS NOT NULL AND status NOT IN ('succeeded', 'failed', 'cancelled');
CREATE UNIQUE INDEX idx_step_runs_open_peer
  ON step_runs(run_id, peer_id)
  WHERE peer_id IS NOT NULL AND status NOT IN ('succeeded', 'failed', 'cancelled');
CREATE INDEX idx_step_runs_run ON step_runs(run_id, started_at);

CREATE TABLE worktree_allocations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_run_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE RESTRICT,
  node_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(step_run_id, resource_id),
  FOREIGN KEY (step_run_id, run_id, space_id) REFERENCES step_runs(id, run_id, space_id) ON DELETE CASCADE
);

CREATE TABLE triggers (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  last_triggered_at INTEGER,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  matter_id TEXT,
  run_id TEXT,
  step_run_id TEXT,
  node_id TEXT NOT NULL DEFAULT 'local',
  output_name TEXT NOT NULL DEFAULT 'default',
  revision INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  uri_or_path TEXT NOT NULL,
  digest TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  UNIQUE(id, space_id),
  CHECK (matter_id IS NOT NULL OR run_id IS NOT NULL),
  CHECK (step_run_id IS NULL OR run_id IS NOT NULL),
  FOREIGN KEY (matter_id, space_id) REFERENCES matters(id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (run_id, space_id) REFERENCES work_runs(id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (step_run_id, run_id, space_id) REFERENCES step_runs(id, run_id, space_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_artifacts_step_output_rev ON artifacts(step_run_id, output_name, revision) WHERE step_run_id IS NOT NULL;
CREATE INDEX idx_artifacts_matter ON artifacts(matter_id, created_at DESC);
CREATE INDEX idx_artifacts_run ON artifacts(run_id, created_at DESC);

CREATE TABLE peer_messages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  from_step_run_id TEXT NOT NULL,
  from_peer TEXT NOT NULL,
  to_peer TEXT NOT NULL,
  to_step_run_id TEXT NOT NULL,
  hop_number INTEGER NOT NULL CHECK (hop_number > 0),
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  body TEXT NOT NULL,
  published_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
  delivered_stage_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  UNIQUE(id, space_id),
  UNIQUE(from_step_run_id, idempotency_key),
  FOREIGN KEY (run_id, space_id) REFERENCES work_runs(id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (from_step_run_id, run_id, space_id) REFERENCES step_runs(id, run_id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (to_step_run_id, run_id, space_id) REFERENCES step_runs(id, run_id, space_id) ON DELETE CASCADE
);
CREATE INDEX idx_peer_messages_step_queue ON peer_messages(run_id, to_step_run_id, status, created_at);
CREATE UNIQUE INDEX idx_peer_messages_recipient_inflight
  ON peer_messages(to_step_run_id)
  WHERE status IN ('delivering', 'uncertain');

CREATE TABLE peer_message_artifacts (
  message_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  PRIMARY KEY (message_id, artifact_id),
  FOREIGN KEY (message_id, space_id) REFERENCES peer_messages(id, space_id) ON DELETE CASCADE,
  FOREIGN KEY (artifact_id, space_id) REFERENCES artifacts(id, space_id) ON DELETE CASCADE
);`
