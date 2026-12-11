import type { DatabaseSync } from 'node:sqlite'
import { WorkbenchSpaceV2 } from '@conclave/protocol'
import { openSharedDatabase, runInTransaction } from './sqlite-transaction'
import { INTAKE_SCHEMA, WORKSPACE_PANES_SCHEMA } from './legacy-workbench-schema'
import { TOOLKIT_SCHEMA } from './toolkit-schema'
import { migrateDeliveryLedger } from './delivery-ledger-schema'
import { WORKFLOW_SCHEMA } from './workflow-schema'
import { archiveLegacyTables, backfillWorkflowHistory } from './workflow-history'
import { SAVED_WORKBENCH_SCHEMA, seedSavedWorkbenchViews } from './saved-workbench-schema'

const TASK_AUTO_RUN_MIGRATION = 'ALTER TABLE tasks ADD COLUMN auto_run INTEGER NOT NULL DEFAULT 0;'

// Append-only: each entry upgrades PRAGMA user_version by one.
export const MIGRATIONS = [
  `CREATE TABLE tasks (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     details TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL,
     repo_path TEXT,
     agent TEXT,
     worktree_path TEXT,
     branch TEXT,
     session_id TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX tasks_status ON tasks(status);
   CREATE INDEX tasks_session ON tasks(session_id);`,
  // Retired: it folded statuses no install still holds. Kept empty so later entries keep their versions.
  '',
  // A task spans several repos, and may wait on other tasks.
  `CREATE TABLE task_repos (
     task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     path TEXT NOT NULL,
     worktree_path TEXT,
     branch TEXT,
     PRIMARY KEY (task_id, position)
   );
   INSERT INTO task_repos (task_id, position, path, worktree_path, branch)
     SELECT id, 0, repo_path, worktree_path, branch FROM tasks WHERE repo_path IS NOT NULL;
   ALTER TABLE tasks DROP COLUMN repo_path;
   ALTER TABLE tasks DROP COLUMN worktree_path;
   ALTER TABLE tasks DROP COLUMN branch;
   CREATE TABLE task_dependencies (
     task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     depends_on TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     PRIMARY KEY (task_id, depends_on)
   );
   CREATE INDEX task_dependencies_depends_on ON task_dependencies(depends_on);`,
  // Projects offered again when picking one (see ProjectRegistry), seeded from what tasks already use.
  `CREATE TABLE known_repos (path TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
   INSERT INTO known_repos (path, used_at)
     SELECT r.path, MAX(t.updated_at) FROM task_repos r JOIN tasks t ON t.id = r.task_id GROUP BY r.path;`,
  // Refining sessions, the plan an agent hands back, and what accepting it replaced.
  `ALTER TABLE tasks ADD COLUMN refine_session_id TEXT;
   ALTER TABLE tasks ADD COLUMN proposal TEXT;
   ALTER TABLE tasks ADD COLUMN previous_details TEXT;
   CREATE INDEX tasks_refine_session ON tasks(refine_session_id);`,
  // Redoing a done task: the new task points back at the one it replaces.
  `ALTER TABLE tasks ADD COLUMN derived_from TEXT;
   ALTER TABLE tasks ADD COLUMN abandon_reason TEXT;`,
  // Tasks imported from an issue tracker, and the issues the user chose not to import.
  `ALTER TABLE tasks ADD COLUMN source TEXT;
   CREATE TABLE dismissed_issues (
     kind TEXT NOT NULL,
     key TEXT NOT NULL,
     dismissed_at INTEGER NOT NULL,
     PRIMARY KEY (kind, key)
   );`,
  // Sources became pluggable: a source names its provider and instance (Jira was the only one),
  // and the issue text moved out of the details into its own snapshot.
  `ALTER TABLE tasks ADD COLUMN source_snapshot TEXT;
   UPDATE tasks SET source = json_object(
       'provider', 'jira', 'instance', 'default', 'name', 'Jira',
       'key', json_extract(source, '$.key'), 'url', json_extract(source, '$.url'))
     WHERE source IS NOT NULL AND json_valid(source) AND json_extract(source, '$.kind') = 'jira';
   CREATE TABLE dismissed_issues_v2 (
     provider TEXT NOT NULL,
     instance TEXT NOT NULL,
     key TEXT NOT NULL,
     dismissed_at INTEGER NOT NULL,
     PRIMARY KEY (provider, instance, key)
   );
   INSERT INTO dismissed_issues_v2 (provider, instance, key, dismissed_at)
     SELECT kind, 'default', key, dismissed_at FROM dismissed_issues;
   DROP TABLE dismissed_issues;
   ALTER TABLE dismissed_issues_v2 RENAME TO dismissed_issues;`,
  // Images the user attached to a task, as a JSON list of attachment ids and names.
  `ALTER TABLE tasks ADD COLUMN images TEXT;`,
  `CREATE TABLE conversations (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, title_locked INTEGER NOT NULL,
     agent TEXT NOT NULL, workspace_path TEXT NOT NULL, managed_workspace INTEGER NOT NULL,
     session_id TEXT, output_offset INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );
   CREATE INDEX conversations_updated ON conversations(updated_at DESC);
   CREATE INDEX conversations_session ON conversations(session_id);
   CREATE TABLE conversation_stages (
     id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     agent TEXT NOT NULL, provider_session_id TEXT, session_id TEXT,
     received_sequence INTEGER NOT NULL DEFAULT 0,
     started_at INTEGER NOT NULL, ended_at INTEGER, exit_code INTEGER
   );
   CREATE INDEX conversation_stages_history ON conversation_stages(conversation_id, started_at DESC);
   CREATE TABLE conversation_messages (
     sequence INTEGER PRIMARY KEY AUTOINCREMENT,
     conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     stage_id TEXT NOT NULL REFERENCES conversation_stages(id) ON DELETE CASCADE,
     role TEXT NOT NULL, agent TEXT NOT NULL, text TEXT NOT NULL,
     event_key TEXT NOT NULL, complete INTEGER NOT NULL, created_at INTEGER NOT NULL,
     UNIQUE(stage_id, event_key)
   );
   CREATE INDEX conversation_messages_history ON conversation_messages(conversation_id, sequence);`,
  `ALTER TABLE conversations ADD COLUMN project_paths TEXT NOT NULL DEFAULT '[]';
   UPDATE conversations SET project_paths = json_array(workspace_path) WHERE managed_workspace = 0;`,
  // How the last run ended, and whether its agent is waiting for the user.
  `ALTER TABLE tasks ADD COLUMN last_exit TEXT;
   ALTER TABLE tasks ADD COLUMN awaiting_input INTEGER NOT NULL DEFAULT 0;`,
  // Each project's HEAD when a conversation started, keyed by path: its later commits are its own.
  `ALTER TABLE conversations ADD COLUMN project_starts TEXT NOT NULL DEFAULT '{}';`,
  // Shells in the app's terminal panel, which the daemon keeps running across core restarts.
  `CREATE TABLE terminals (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL
   );`,
  // A stage runs its agent as a TUI or in chat mode; a chat stage's output is read up to chat_offset.
  `ALTER TABLE conversation_stages ADD COLUMN mode TEXT NOT NULL DEFAULT 'tui';
   ALTER TABLE conversation_stages ADD COLUMN chat_offset INTEGER NOT NULL DEFAULT 0;`,
  // What a conversation last chose for its chat stages: permission mode, model, effort, bypass.
  `ALTER TABLE conversations ADD COLUMN chat_options TEXT NOT NULL DEFAULT '{}';`,
  // A task run in the chat view: the plan it kept, the conversation it runs in (which knows its
  // task, so the link has one home), and which of that conversation's stages may only plan.
  `ALTER TABLE tasks ADD COLUMN plan TEXT;
   ALTER TABLE conversations ADD COLUMN task_id TEXT;
   CREATE INDEX conversations_task ON conversations(task_id);
   ALTER TABLE conversation_stages ADD COLUMN plan_only INTEGER NOT NULL DEFAULT 0;`,
  // Where each repo's branch is to start, as the task picked it, and where it did (JSON).
  `ALTER TABLE task_repos ADD COLUMN start_ref TEXT;
   ALTER TABLE task_repos ADD COLUMN start TEXT;`,
  // Branches the user switched a conversation's projects to since its agent last heard (JSON).
  `ALTER TABLE conversations ADD COLUMN switched_branches TEXT NOT NULL DEFAULT '{}';`,
  // Commands the user keeps for the terminal panel.
  `CREATE TABLE terminal_commands (
     id TEXT PRIMARY KEY, label TEXT NOT NULL, command TEXT NOT NULL, run INTEGER NOT NULL,
     project_path TEXT, created_at INTEGER NOT NULL
   );`,
  // A chat turn the usage limit stopped, and core's plan to go on once it lifts (UsageLimitService).
  `CREATE TABLE conversation_usage_limits (
     id TEXT PRIMARY KEY,
     conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     stage_id TEXT NOT NULL, item_id TEXT NOT NULL, agent TEXT NOT NULL,
     resets_at INTEGER, continue_at INTEGER, auto_continue INTEGER NOT NULL,
     status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, continued_at INTEGER,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
     UNIQUE (stage_id, item_id)
   );
   CREATE INDEX conversation_usage_limits_due ON conversation_usage_limits(status, continue_at);`,
  // Each time an agent worked on a task, and what the user made of it (see AgentRunStore). No
  // foreign key: a deleted task's runs still count toward how its agent did.
  `CREATE TABLE agent_runs (
     id TEXT PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL, view TEXT NOT NULL,
     agent TEXT NOT NULL, model TEXT, effort TEXT,
     started_at INTEGER NOT NULL, ended_at INTEGER, ended_by TEXT, exit_code INTEGER,
     input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, work_ms INTEGER,
     outcome TEXT, outcome_at INTEGER
   );
   CREATE INDEX agent_runs_task ON agent_runs(task_id, started_at DESC);`,
  // Each chat turn as it ended, for how each agent does in conversations (ChatTurnStore), and the
  // stages already counted. No foreign key, as with agent_runs: a deleted conversation still counts.
  `CREATE TABLE chat_turns (
     stage_id TEXT NOT NULL, item_id TEXT NOT NULL, conversation_id TEXT NOT NULL, task_id TEXT,
     agent TEXT NOT NULL, model TEXT, state TEXT NOT NULL, duration_ms INTEGER,
     input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
     usage_limit INTEGER NOT NULL DEFAULT 0, ended_at INTEGER NOT NULL,
     PRIMARY KEY (stage_id, item_id)
   );
   CREATE INDEX chat_turns_agent ON chat_turns(agent, model);
   CREATE TABLE chat_turn_stages (stage_id TEXT PRIMARY KEY, counted_at INTEGER NOT NULL);`,
  // 0.11 dropped the terminal view, and what it left goes: tasks run in a terminal and their runs
  // (their worktrees stay on disk, for the worktree page to clean), each conversation's terminal
  // stages and the messages they recorded, and a conversation with no other stage left.
  `DELETE FROM tasks WHERE session_id IS NOT NULL
     AND id NOT IN (SELECT task_id FROM conversations WHERE task_id IS NOT NULL);
   DELETE FROM agent_runs WHERE view = 'terminal';
   DELETE FROM conversations WHERE id IN (SELECT conversation_id FROM conversation_stages WHERE mode = 'tui')
     AND id NOT IN (SELECT conversation_id FROM conversation_stages WHERE mode = 'chat');
   UPDATE conversations SET session_id = NULL
     WHERE session_id IN (SELECT session_id FROM conversation_stages WHERE mode = 'tui');
   DELETE FROM conversation_stages WHERE mode = 'tui';
   DROP INDEX tasks_session;
   DROP INDEX tasks_refine_session;
   ALTER TABLE tasks DROP COLUMN session_id;
   ALTER TABLE tasks DROP COLUMN refine_session_id;
   ALTER TABLE tasks DROP COLUMN proposal;
   ALTER TABLE tasks DROP COLUMN previous_details;
   ALTER TABLE tasks DROP COLUMN last_exit;
   ALTER TABLE conversations DROP COLUMN output_offset;
   ALTER TABLE conversation_stages DROP COLUMN mode;
   ALTER TABLE agent_runs DROP COLUMN view;
   ALTER TABLE agent_runs DROP COLUMN exit_code;`,
  // When the user pinned a conversation to the top of the list.
  `ALTER TABLE conversations ADD COLUMN pinned_at INTEGER;`,
  // Runs the user scheduled for later (ScheduleService). No foreign keys: a run outlives its target,
  // to say what became of it. check_at: when to look at the agent's quota again.
  `CREATE TABLE scheduled_runs (
     id TEXT PRIMARY KEY, target TEXT NOT NULL, title TEXT NOT NULL, agent TEXT NOT NULL,
     not_before INTEGER, check_at INTEGER, resets_at INTEGER, position REAL NOT NULL,
     status TEXT NOT NULL, conversation_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT,
     created_at INTEGER NOT NULL, settled_at INTEGER, updated_at INTEGER NOT NULL
   );
   CREATE INDEX scheduled_runs_status ON scheduled_runs(status, position);`,
  // Resuming after a usage limit became a scheduled run of its own kind: what still waited (or was
  // being tried) moves over, with the time the limit lifts; what the user had turned off goes.
  `INSERT INTO scheduled_runs (id, target, title, agent, not_before, check_at, resets_at, position, status, conversation_id, attempts, error, created_at, settled_at, updated_at)
     SELECT l.id,
       json_object('kind', 'resume', 'conversationId', l.conversation_id, 'stageId', l.stage_id, 'itemId', l.item_id),
       COALESCE((SELECT c.title FROM conversations c WHERE c.id = l.conversation_id), ''), l.agent,
       l.resets_at + 5000, l.continue_at, l.resets_at,
       (SELECT COALESCE(MAX(position), 0) FROM scheduled_runs) + ROW_NUMBER() OVER (ORDER BY l.created_at, l.rowid),
       CASE l.status WHEN 'retrying' THEN 'starting' ELSE 'waiting' END,
       NULL, l.attempts, l.error, l.created_at, NULL, l.updated_at
     FROM conversation_usage_limits l
     WHERE l.status IN ('waiting', 'retrying') AND l.auto_continue = 1;
   DROP INDEX conversation_usage_limits_due;
   DROP TABLE conversation_usage_limits;`,
  // The user's own chat commands (ChatCommandStore). A name is taken once per project, and once
  // across all of them: '' stands for every project, since NULLs never clash in a unique index.
  `CREATE TABLE chat_commands (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, prompt TEXT NOT NULL,
     project_path TEXT, created_at INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX chat_commands_name ON chat_commands(lower(name), coalesce(project_path, ''));`,
  // A terminal an agent opened for a command: it stays after the command ends, with how it
  // ended, until the user closes it.
  `ALTER TABLE terminals ADD COLUMN conversation_id TEXT;
   ALTER TABLE terminals ADD COLUMN command TEXT;
   ALTER TABLE terminals ADD COLUMN exited INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE terminals ADD COLUMN exit_code INTEGER;`,
  // Routines (RoutineService) start a run on a schedule; each run is a scheduled_run with the
  // routine's id, the occurrence it stands for (unique per routine, so a start interrupted
  // between inserting the run and moving the routine on cannot make a second), how its turn
  // ended and when the user looked. A conversation remembers the routine that opened it. No
  // foreign keys, as a run outlives its target. A core from before this migration cannot read
  // a run with a routine target: do not downgrade past it.
  `CREATE TABLE routines (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
     schedule TEXT NOT NULL, target TEXT NOT NULL,
     next_run_at INTEGER, last_fired_at INTEGER,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );
   CREATE INDEX routines_due ON routines(enabled, next_run_at);
   ALTER TABLE scheduled_runs ADD COLUMN routine_id TEXT;
   ALTER TABLE scheduled_runs ADD COLUMN due_at INTEGER;
   ALTER TABLE scheduled_runs ADD COLUMN finished_at INTEGER;
   ALTER TABLE scheduled_runs ADD COLUMN outcome TEXT;
   ALTER TABLE scheduled_runs ADD COLUMN seen_at INTEGER;
   CREATE UNIQUE INDEX scheduled_runs_occurrence ON scheduled_runs(routine_id, due_at) WHERE routine_id IS NOT NULL;
   CREATE INDEX scheduled_runs_routine ON scheduled_runs(routine_id, created_at DESC) WHERE routine_id IS NOT NULL;
   ALTER TABLE conversations ADD COLUMN routine_id TEXT;`,
  // The conversation a fork was made from; kept after the source is deleted, as a name only.
  `ALTER TABLE conversations ADD COLUMN forked_from_id TEXT;`,
  // The mode, model and effort a task starts in when a start names none (Task.launch, JSON).
  `ALTER TABLE tasks ADD COLUMN launch TEXT;`,
  // Group chats (DiscussionService). Each member talks in a conversation of its own, which carries
  // the discussion's id; a post's delivered lists the members it has been sent to.
  `CREATE TABLE discussions (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, topic TEXT NOT NULL, project_paths TEXT NOT NULL DEFAULT '[]',
     chair_id TEXT NOT NULL, max_rounds INTEGER NOT NULL, anonymous INTEGER NOT NULL DEFAULT 0,
     state TEXT NOT NULL, step TEXT, round INTEGER NOT NULL DEFAULT 0, last_round INTEGER NOT NULL DEFAULT 0,
     pinned_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   );
   CREATE TABLE discussion_members (
     id TEXT PRIMARY KEY, discussion_id TEXT NOT NULL, position INTEGER NOT NULL, conversation_id TEXT NOT NULL,
     agent TEXT NOT NULL, model TEXT, effort TEXT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT ''
   );
   CREATE INDEX discussion_members_discussion ON discussion_members(discussion_id, position);
   CREATE INDEX discussion_members_conversation ON discussion_members(conversation_id);
   CREATE TABLE discussion_posts (
     id TEXT PRIMARY KEY, discussion_id TEXT NOT NULL, sequence INTEGER NOT NULL, round INTEGER NOT NULL,
     member_id TEXT, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', mentions TEXT NOT NULL DEFAULT '[]',
     delivered TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
     UNIQUE (discussion_id, sequence)
   );
   ALTER TABLE conversations ADD COLUMN discussion_id TEXT;`,
  // A member taken out of a group chat stays, for the name on what it said.
  `ALTER TABLE discussion_members ADD COLUMN removed_at INTEGER;`,
  // The user moves a group chat on to a new topic: the post that does, and the round before it opened.
  `ALTER TABLE discussions ADD COLUMN topic_start INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE discussion_posts ADD COLUMN topic INTEGER NOT NULL DEFAULT 0;`,
  // A task redone in place keeps its earlier goes (Task.attempts, JSON).
  `ALTER TABLE tasks ADD COLUMN attempts TEXT;`,
  // Conversations and group chats the user put away.
  `ALTER TABLE conversations ADD COLUMN archived_at INTEGER;
   ALTER TABLE discussions ADD COLUMN archived_at INTEGER;`,
  // English words for the branch of a task whose title git cannot name one after (Task.slug).
  `ALTER TABLE tasks ADD COLUMN slug TEXT;`,
  `ALTER TABLE tasks ADD COLUMN squad_id TEXT;
   ALTER TABLE conversations ADD COLUMN squad_run_id TEXT;
   ALTER TABLE conversations ADD COLUMN workspace_read_only INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE squads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE squad_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX squad_runs_task ON squad_runs(task_id);`,
  // A conversation's to-dos (TodoStore): its groups as one JSON list.
  `CREATE TABLE conversation_todos (conversation_id TEXT PRIMARY KEY, groups TEXT NOT NULL);`,
  // NULL keeps the legacy defaults; an explicit empty string removes extra discussion requirements.
  `ALTER TABLE discussions ADD COLUMN requirements TEXT;`,
  // The inbox issue a conversation was opened to look into (a TaskSource as JSON).
  `ALTER TABLE conversations ADD COLUMN source TEXT;`,
  `ALTER TABLE conversations ADD COLUMN helper_of TEXT;
   CREATE UNIQUE INDEX conversations_helper ON conversations(helper_of) WHERE helper_of IS NOT NULL;`,
  `CREATE TABLE small_model_jobs (id TEXT PRIMARY KEY, conversation_id TEXT, ended_at INTEGER, data TEXT NOT NULL);
   CREATE INDEX small_model_jobs_ended ON small_model_jobs(ended_at);`,
  `CREATE TABLE small_model_price_versions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   ALTER TABLE small_model_jobs ADD COLUMN price_version TEXT;
   ALTER TABLE small_model_jobs ADD COLUMN stats_data TEXT;
   CREATE INDEX small_model_jobs_unversioned ON small_model_jobs(id) WHERE price_version IS NULL;`,
  // A watermark keeps replayed turns from requesting another title after core restarts.
  `ALTER TABLE conversations ADD COLUMN title_sequence INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE conversations ADD COLUMN title_rounds INTEGER NOT NULL DEFAULT 0;
   UPDATE conversations SET title_sequence = COALESCE((SELECT MAX(sequence) FROM conversation_messages
     WHERE conversation_id = conversations.id AND role = 'assistant' AND complete = 1), 0);
   UPDATE conversations SET title_rounds = 1 WHERE title_sequence > 0;`,
  // A project's setup or check run in a worktree (Terminal.purpose), rather than an agent's command.
  `ALTER TABLE terminals ADD COLUMN purpose TEXT;`,
  // When the user last took a conversation out of the archive, which auto-archiving counts as activity.
  `ALTER TABLE conversations ADD COLUMN restored_at INTEGER;`,
  // Historical routing markers. Keep them so retired conversations cannot start on native billing.
  `ALTER TABLE conversations ADD COLUMN model_provider TEXT;
   ALTER TABLE conversation_stages ADD COLUMN provider_route TEXT;`,
  TASK_AUTO_RUN_MIGRATION,
  // Sessions an agent ran outside Conclave, imported as conversations: how far each was taken in
  // (its last record's time) and how its file stood then.
  `CREATE TABLE session_imports (
     agent TEXT NOT NULL, provider_session_id TEXT NOT NULL,
     conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     imported_through INTEGER NOT NULL, source_modified_at INTEGER NOT NULL,
     PRIMARY KEY (agent, provider_session_id)
   );`,
  // The agent account a stage ran on (AgentAccount.id); null on a provider, or for an agent without accounts.
  `ALTER TABLE conversation_stages ADD COLUMN account TEXT;`,
  `CREATE TABLE agent_cli_operations (agent TEXT PRIMARY KEY, data TEXT NOT NULL);`,
  `CREATE TABLE usage_records (file TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file,id));
   CREATE INDEX usage_records_at ON usage_records(at);
   CREATE TABLE usage_scan_files (file TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE usage_stage_identities (stage TEXT PRIMARY KEY, identity TEXT);
   CREATE TABLE usage_rebuilt_stages (stage TEXT PRIMARY KEY);
   CREATE TABLE usage_quota_samples (scope TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scope,at));
   CREATE TABLE usage_automation_policies (scope TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE usage_automation_log (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);`,
  // An additional project a task only reads, and the folders its conversation may only read (JSON).
  `ALTER TABLE task_repos ADD COLUMN is_reference INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE conversations ADD COLUMN reference_paths TEXT NOT NULL DEFAULT '[]';`,
  `CREATE TABLE agent_profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE agent_calls (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX agent_calls_parent ON agent_calls(parent_id);
   ALTER TABLE conversations ADD COLUMN agent_profile TEXT;
   ALTER TABLE conversations ADD COLUMN parent_conversation_id TEXT;
   ALTER TABLE conversations ADD COLUMN agent_call_id TEXT;`,
  `CREATE TABLE git_favorites (
     repository TEXT NOT NULL, ref TEXT NOT NULL, favorite INTEGER NOT NULL,
     PRIMARY KEY (repository, ref)
   );`,
  // Pages the user keeps for the built-in browser, one row per address.
  `CREATE TABLE bookmarks (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, url TEXT NOT NULL UNIQUE, folder TEXT, created_at INTEGER NOT NULL
   );`,
  // A started run stops holding its agent once the user carries its conversation on; a waiting
  // run names the run it waits behind.
  `ALTER TABLE scheduled_runs ADD COLUMN released_at INTEGER;
   ALTER TABLE scheduled_runs ADD COLUMN held_by TEXT;`,
  // Keep the concluding chair turn for groups created before the summary became optional.
  `ALTER TABLE discussions ADD COLUMN summarize INTEGER NOT NULL DEFAULT 1;`,
  `CREATE TABLE conversation_deletions (root_id TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE conversation_native_sessions (
     conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     agent TEXT NOT NULL, provider_session_id TEXT NOT NULL, cwd TEXT NOT NULL, account TEXT, home TEXT, native TEXT,
     PRIMARY KEY (conversation_id, agent, provider_session_id, cwd)
   );`,
  `ALTER TABLE conversations ADD COLUMN initial_message TEXT;`,
  `ALTER TABLE conversation_native_sessions ADD COLUMN artifacts TEXT;`,
  // What "done" means for a task, kept apart from the task row (TaskContract as JSON).
  `CREATE TABLE task_contracts (
     task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
     version INTEGER NOT NULL,
     data TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  // One autonomous run of a task: its plan, attempts and state, kept as one JSON snapshot.
  `CREATE TABLE flows (
     id TEXT PRIMARY KEY,
     task_id TEXT NOT NULL,
     data TEXT NOT NULL
   );
   CREATE INDEX flows_task ON flows(task_id);`,
  // The user's ideas and standalone to-dos. A conversation or task is attached when they start one.
  `CREATE TABLE ideas (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     notes TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL,
     tags TEXT NOT NULL DEFAULT '[]',
     project_path TEXT,
     conversation_id TEXT,
     task_id TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX ideas_status ON ideas(status, updated_at DESC);`,
  // The user's MCP servers a conversation hands its agents, by name (JSON); null when it has none
  // of its own. A child agent (test author, replanner) keeps the selection it works for.
  `ALTER TABLE conversations ADD COLUMN mcp_servers TEXT;`,
  // Multi-workbench spaces, triage pool, archiving, deliverables and monthly digest metadata.
  `ALTER TABLE tasks ADD COLUMN space_id TEXT NOT NULL DEFAULT 'default';
   ALTER TABLE tasks ADD COLUMN triage INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN custom_fields TEXT;
   ALTER TABLE tasks ADD COLUMN completed_at INTEGER;
   ALTER TABLE tasks ADD COLUMN archived_at INTEGER;
   ALTER TABLE tasks ADD COLUMN resolution_summary TEXT;
   ALTER TABLE tasks ADD COLUMN deliverables TEXT;
   ALTER TABLE tasks ADD COLUMN publications TEXT;
   CREATE INDEX tasks_space ON tasks(space_id, archived_at, updated_at DESC);
   ALTER TABLE conversations ADD COLUMN space_id TEXT NOT NULL DEFAULT 'default';
   ALTER TABLE conversations ADD COLUMN preferred_account TEXT;
   CREATE INDEX conversations_space ON conversations(space_id, updated_at DESC);
   CREATE TABLE workbench_spaces (
     id TEXT PRIMARY KEY,
     position INTEGER NOT NULL,
     data TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );`,
  `CREATE TABLE chat_checkpoints (
     id TEXT PRIMARY KEY,
     conversation_id TEXT NOT NULL,
     stage_id TEXT NOT NULL,
     turn_item_id TEXT NOT NULL,
     repo_path TEXT NOT NULL,
     ref TEXT NOT NULL,
     commit_sha TEXT NOT NULL,
     previous_ref TEXT,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX chat_checkpoints_conversation ON chat_checkpoints(conversation_id, created_at DESC);`,
  `CREATE TABLE outbox_effects (
     id TEXT PRIMARY KEY,
     lane_key TEXT NOT NULL,
     type TEXT NOT NULL,
     payload TEXT NOT NULL,
     status TEXT NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0,
     max_attempts INTEGER NOT NULL DEFAULT 3,
     process_bound INTEGER NOT NULL DEFAULT 0,
     last_error TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     finished_at INTEGER
   );
   CREATE INDEX outbox_effects_status ON outbox_effects(status, lane_key, created_at);
   CREATE TABLE domain_events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     stream_id TEXT NOT NULL,
     type TEXT NOT NULL,
     payload TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE INDEX domain_events_stream ON domain_events(stream_id, seq);`,
  `CREATE TABLE capability_runs (
     id TEXT PRIMARY KEY,
     task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
     request_id TEXT UNIQUE NOT NULL,
     action_id TEXT NOT NULL,
     node_id TEXT NOT NULL,
     node_label TEXT NOT NULL,
     node_url TEXT,
     audio_hash TEXT NOT NULL,
     audio_base64 TEXT,
     status TEXT NOT NULL,
     segments TEXT,
     error TEXT,
     created_at INTEGER NOT NULL,
     reviewed_at INTEGER,
     next_poll_at INTEGER
   );
   CREATE INDEX capability_runs_task ON capability_runs(task_id, created_at DESC);
   CREATE INDEX capability_runs_poll ON capability_runs(next_poll_at) WHERE next_poll_at IS NOT NULL;`,
  WORKFLOW_SCHEMA
]


export function migrateCoreDatabase(db: DatabaseSync, target = 83): void {
  runInTransaction(db, () => {
    let version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    // Parallel development builds used version 50 for either auto-run or session imports.
    if (version === 50 && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_imports'").get()) {
      if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='auto_run'").get()) db.exec(TASK_AUTO_RUN_MIGRATION)
      db.exec('PRAGMA user_version = 51')
      version = 51
    }
    for (const sql of MIGRATIONS.slice(version, target)) {
      db.exec(sql)
      if (sql === WORKFLOW_SCHEMA) backfillWorkflowHistory(db)
      db.exec(`PRAGMA user_version = ${++version}`)
    }
    if (target >= 73 && version < 73) {
      db.exec('PRAGMA defer_foreign_keys = ON')
      backfillWorkflowHistory(db)
      // Retired delegation records can supply the only link to a child chat.
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agent_calls'").get()) {
        db.exec(`UPDATE conversations AS child SET parent_conversation_id=c.parent_id
          FROM agent_calls AS c WHERE child.parent_conversation_id IS NULL
          AND json_valid(c.data) AND json_extract(c.data,'$.conversationId')=child.id`)
      }
      archiveLegacyTables(db)
      db.exec('CREATE INDEX IF NOT EXISTS idx_step_runs_conversation ON step_runs(conversation_id) WHERE conversation_id IS NOT NULL')
      db.exec('PRAGMA user_version = 73')
      version = 73
    }
    if (target >= 74 && version < 74) db.exec(`CREATE TABLE IF NOT EXISTS federated_routes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('conversation', 'terminal')),
      node_id TEXT NOT NULL,
      remote_id TEXT NOT NULL,
      space_id TEXT NOT NULL,
      state_json TEXT NOT NULL,
      chat_json TEXT,
      UNIQUE (kind, node_id, remote_id)
    );
    CREATE INDEX IF NOT EXISTS federated_pty_sessions ON federated_routes (node_id, json_extract(state_json, '$.sessionId')) WHERE kind='terminal';
    PRAGMA user_version = 74`)
    if (target >= 75 && version < 75) db.exec(`ALTER TABLE terminals ADD COLUMN space_id TEXT;
    UPDATE terminals SET space_id=COALESCE((SELECT space_id FROM conversations WHERE id=terminals.conversation_id), 'default')
      WHERE conversation_id IS NOT NULL OR command IS NULL;
    PRAGMA user_version = 75`)
    if (target >= 76 && version < 76) {
      db.exec(SAVED_WORKBENCH_SCHEMA)
      for (const row of db.prepare('SELECT data_json FROM workbench_spaces_v2').all()) {
        seedSavedWorkbenchViews(db, WorkbenchSpaceV2.parse(JSON.parse(String(row.data_json))))
      }
      db.exec('PRAGMA user_version = 76')
    }
    if (target >= 77 && version < 77) {
      db.exec(WORKSPACE_PANES_SCHEMA)
      db.exec(TOOLKIT_SCHEMA)
      migrateDeliveryLedger(db)
      db.exec(INTAKE_SCHEMA)
      db.exec('PRAGMA user_version = 77')
    }
    if (target >= 78 && version < 78) db.exec(`ALTER TABLE conversations ADD COLUMN line_metadata TEXT;
    PRAGMA user_version = 78`)
    if (target >= 79 && version < 79) db.exec(`ALTER TABLE terminals ADD COLUMN maintenance INTEGER NOT NULL DEFAULT 0;
    UPDATE terminals SET maintenance = 1 WHERE conversation_id IS NULL AND command IS NOT NULL AND title GLOB '升级 ?* CLI';
    PRAGMA user_version = 79`)
    if (target >= 80 && version < 80) db.exec(`ALTER TABLE conversation_stages ADD COLUMN context_receipt_json TEXT;
    PRAGMA user_version = 80`)
    if (target >= 81 && version < 81) db.exec(`CREATE TABLE conversation_project_anchors (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      project_path TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (conversation_id, project_path)
    );
    CREATE INDEX conversation_anchor_commit ON conversation_project_anchors
      (json_extract(data, '$.repositoryPath'), json_extract(data, '$.anchorCommit'));
    PRAGMA user_version = 81`)
    if (target >= 82 && version < 82) db.exec(`CREATE TABLE IF NOT EXISTS agent_catalogs (
      agent TEXT NOT NULL,
      account TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (agent, account)
    );
    PRAGMA user_version = 82`)
    // The old Antigravity picker stored native Auto under the name "bypass".
    if (target >= 83 && version < 83) db.exec(`UPDATE conversations SET chat_options = json_set(chat_options, '$.permissionMode', 'auto')
      WHERE agent = 'antigravity' AND json_valid(chat_options) AND json_extract(chat_options, '$.permissionMode') = 'bypass';
      PRAGMA user_version = 83`)
  })
}

export class CoreDatabase {
  private readonly db: DatabaseSync
  private readonly ownsDb: boolean

  constructor(fileOrDb: string | DatabaseSync) {
    this.ownsDb = typeof fileOrDb === 'string'
    this.db = typeof fileOrDb === 'string' ? openSharedDatabase(fileOrDb) : fileOrDb
    try {
      migrateCoreDatabase(this.db)
    } catch (error) {
      if (this.ownsDb) this.db.close()
      throw error
    }
  }

  database(): DatabaseSync {
    return this.db
  }

  close(): void {
    if (this.ownsDb) this.db.close()
  }
}
