import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrateCoreDatabase } from './core-database'
import { ConversationStore } from './conversation-store'
import { expect, it } from 'vitest'
import { upgradeFrom } from '../test/migration-fixture'

it('upgrades v1 with tasks.id', () => {
  expect(upgradeFrom(1, '_legacy_tasks')).toContain('id')
})

it('upgrades v2 with tasks.title', () => {
  expect(upgradeFrom(2, '_legacy_tasks')).toContain('title')
})

it('upgrades v3 with task_repos.position', () => {
  expect(upgradeFrom(3, '_legacy_task_repos')).toContain('position')
})

it('upgrades v4 with known_repos.used_at', () => {
  expect(upgradeFrom(4, 'known_repos')).toContain('used_at')
})

it('upgrades v5 with tasks.status', () => {
  expect(upgradeFrom(5, '_legacy_tasks')).toContain('status')
})

it('upgrades v6 with tasks.derived_from', () => {
  expect(upgradeFrom(6, '_legacy_tasks')).toContain('derived_from')
})

it('upgrades v7 with tasks.source', () => {
  expect(upgradeFrom(7, '_legacy_tasks')).toContain('source')
})

it('upgrades v8 with tasks.source_snapshot', () => {
  expect(upgradeFrom(8, '_legacy_tasks')).toContain('source_snapshot')
})

it('upgrades v9 with tasks.images', () => {
  expect(upgradeFrom(9, '_legacy_tasks')).toContain('images')
})

it('upgrades v10 with conversations.workspace_path', () => {
  expect(upgradeFrom(10, 'conversations')).toContain('workspace_path')
})

it('upgrades v11 with conversations.project_paths', () => {
  expect(upgradeFrom(11, 'conversations')).toContain('project_paths')
})

it('upgrades v12 with tasks.awaiting_input', () => {
  expect(upgradeFrom(12, '_legacy_tasks')).toContain('awaiting_input')
})

it('upgrades v13 with conversations.project_starts', () => {
  expect(upgradeFrom(13, 'conversations')).toContain('project_starts')
})

it('upgrades v14 with terminals.session_id', () => {
  expect(upgradeFrom(14, 'terminals')).toContain('session_id')
})

it('upgrades v15 with conversation_stages.chat_offset', () => {
  expect(upgradeFrom(15, 'conversation_stages')).toContain('chat_offset')
})

it('upgrades v16 with conversations.chat_options', () => {
  expect(upgradeFrom(16, 'conversations')).toContain('chat_options')
})

it('upgrades v17 with tasks.plan', () => {
  expect(upgradeFrom(17, '_legacy_tasks')).toContain('plan')
})

it('upgrades v18 with task_repos.start_ref', () => {
  expect(upgradeFrom(18, '_legacy_task_repos')).toContain('start_ref')
})

it('upgrades v19 with conversations.switched_branches', () => {
  expect(upgradeFrom(19, 'conversations')).toContain('switched_branches')
})

it('upgrades v20 with terminal_commands.id', () => {
  expect(upgradeFrom(20, 'terminal_commands')).toContain('id')
})

it('upgrades v21 with scheduled_runs.resets_at', () => {
  expect(upgradeFrom(21, 'scheduled_runs')).toContain('resets_at')
})

it('upgrades v22 with agent_runs.task_id', () => {
  expect(upgradeFrom(22, 'agent_runs')).toContain('task_id')
})

it('upgrades v23 with chat_turns.stage_id', () => {
  expect(upgradeFrom(23, 'chat_turns')).toContain('stage_id')
})

it('upgrades v24 after retiring terminal-only stages', () => {
  expect(upgradeFrom(24, 'conversation_stages')).not.toContain('mode')
})

it('upgrades v25 with conversations.pinned_at', () => {
  expect(upgradeFrom(25, 'conversations')).toContain('pinned_at')
})

it('upgrades v26 with scheduled_runs.target', () => {
  expect(upgradeFrom(26, 'scheduled_runs')).toContain('target')
})

it('upgrades v27 with scheduled_runs.attempts', () => {
  expect(upgradeFrom(27, 'scheduled_runs')).toContain('attempts')
})

it('upgrades v28 with chat_commands.name', () => {
  expect(upgradeFrom(28, 'chat_commands')).toContain('name')
})

it('upgrades v29 with terminals.command', () => {
  expect(upgradeFrom(29, 'terminals')).toContain('command')
})

it('upgrades v30 with routines.schedule', () => {
  expect(upgradeFrom(30, '_legacy_routines')).toContain('schedule')
})

it('upgrades v31 with conversations.forked_from_id', () => {
  expect(upgradeFrom(31, 'conversations')).toContain('forked_from_id')
})

it('upgrades v32 with tasks.launch', () => {
  expect(upgradeFrom(32, '_legacy_tasks')).toContain('launch')
})

it('upgrades v33 with discussions.topic', () => {
  expect(upgradeFrom(33, '_legacy_discussions')).toContain('topic')
})

it('upgrades v34 with discussion_members.removed_at', () => {
  expect(upgradeFrom(34, '_legacy_discussion_members')).toContain('removed_at')
})

it('upgrades v35 with discussions.topic_start', () => {
  expect(upgradeFrom(35, '_legacy_discussions')).toContain('topic_start')
})

it('upgrades v36 with tasks.attempts', () => {
  expect(upgradeFrom(36, '_legacy_tasks')).toContain('attempts')
})

it('upgrades v37 with conversations.archived_at', () => {
  expect(upgradeFrom(37, 'conversations')).toContain('archived_at')
})

it('upgrades v38 with tasks.slug', () => {
  expect(upgradeFrom(38, '_legacy_tasks')).toContain('slug')
})

it('upgrades v39 with tasks.squad_id', () => {
  expect(upgradeFrom(39, '_legacy_tasks')).toContain('squad_id')
})

it('upgrades v40 with conversation_todos.groups', () => {
  expect(upgradeFrom(40, 'conversation_todos')).toContain('groups')
})

it('upgrades v41 with discussions.requirements', () => {
  expect(upgradeFrom(41, '_legacy_discussions')).toContain('requirements')
})

it('upgrades v42 with conversations.source', () => {
  expect(upgradeFrom(42, 'conversations')).toContain('source')
})

it('upgrades v43 with conversations.helper_of', () => {
  expect(upgradeFrom(43, 'conversations')).toContain('helper_of')
})

it('upgrades v44 with small_model_jobs.data', () => {
  expect(upgradeFrom(44, 'small_model_jobs')).toContain('data')
})

it('upgrades v45 with small_model_price_versions.data', () => {
  expect(upgradeFrom(45, 'small_model_price_versions')).toContain('data')
})

it('upgrades v46 with conversations.title_sequence', () => {
  expect(upgradeFrom(46, 'conversations')).toContain('title_sequence')
})

it('upgrades v47 with terminals.purpose', () => {
  expect(upgradeFrom(47, 'terminals')).toContain('purpose')
})

it('upgrades v48 with conversations.restored_at', () => {
  expect(upgradeFrom(48, 'conversations')).toContain('restored_at')
})

it('upgrades v49 with conversations.model_provider', () => {
  expect(upgradeFrom(49, 'conversations')).toContain('model_provider')
})

it('upgrades v50 with tasks.auto_run', () => {
  expect(upgradeFrom(50, '_legacy_tasks')).toContain('auto_run')
})

it('upgrades v51 with session_imports.conversation_id', () => {
  expect(upgradeFrom(51, 'session_imports')).toContain('conversation_id')
})

it('upgrades v52 with conversation_stages.account', () => {
  expect(upgradeFrom(52, 'conversation_stages')).toContain('account')
})

it('upgrades v53 with agent_cli_operations.agent', () => {
  expect(upgradeFrom(53, 'agent_cli_operations')).toContain('agent')
})

it('upgrades v54 with usage_records.file', () => {
  expect(upgradeFrom(54, 'usage_records')).toContain('file')
})

it('upgrades v55 with task_repos.is_reference', () => {
  expect(upgradeFrom(55, '_legacy_task_repos')).toContain('is_reference')
})

it('upgrades v56 with agent_profiles.data', () => {
  expect(upgradeFrom(56, '_legacy_agent_profiles')).toContain('data')
})

it('upgrades v57 with git_favorites.ref', () => {
  expect(upgradeFrom(57, 'git_favorites')).toContain('ref')
})

it('upgrades v58 with bookmarks.id', () => {
  expect(upgradeFrom(58, '_legacy_bookmarks')).toContain('id')
})

it('upgrades v59 with scheduled_runs.released_at', () => {
  expect(upgradeFrom(59, 'scheduled_runs')).toContain('released_at')
})

it('upgrades v60 with discussions.summarize', () => {
  expect(upgradeFrom(60, '_legacy_discussions')).toContain('summarize')
})

it('upgrades v61 with conversation_deletions.data', () => {
  expect(upgradeFrom(61, 'conversation_deletions')).toContain('data')
})

it('upgrades v62 with conversations.initial_message', () => {
  expect(upgradeFrom(62, 'conversations')).toContain('initial_message')
})


it('upgrades v78 terminal rows and marks legacy CLI maintenance without changing other commands', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 78)
    db.exec(`INSERT INTO terminals (id, session_id, cwd, title, created_at, command) VALUES
      ('a', 'upgrade', '/', '升级 Pi CLI', 1, 'pi update --self'),
      ('b', 'install', '/', '安装 Pi CLI', 2, 'npm install'),
      ('c', 'interactive', '/', '升级 Pi CLI', 3, NULL)`)
    migrateCoreDatabase(db)
    migrateCoreDatabase(db)
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 83 })
    expect(db.prepare('SELECT session_id, maintenance FROM terminals ORDER BY created_at').all()).toEqual([
      { session_id: 'upgrade', maintenance: 1 }, { session_id: 'install', maintenance: 0 }, { session_id: 'interactive', maintenance: 0 }
    ])
    expect(db.prepare(`SELECT type, "notnull", dflt_value FROM pragma_table_info('terminals') WHERE name = 'maintenance'`).get())
      .toEqual({ type: 'INTEGER', notnull: 1, dflt_value: '0' })
  } finally { db.close() }
})


it('adds a nullable receipt column to existing stage rows without fabricating receipts', () => {
  const root = mkdtempSync(join(tmpdir(), 'conclave-receipt-migration-'))
  const file = join(root, 'conclave.db')
  const db = new DatabaseSync(file)
  try {
    migrateCoreDatabase(db, 79)
    db.exec(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('old', 'Old chat', 0, 'claude', '/', 0, 1, 1);
      INSERT INTO conversation_stages (id, conversation_id, agent, started_at) VALUES ('old-stage', 'old', 'claude', 1)`)
    migrateCoreDatabase(db)
    expect(db.prepare('SELECT context_receipt_json FROM conversation_stages WHERE id = ?').get('old-stage'))
      .toEqual({ context_receipt_json: null })
    const store = new ConversationStore(file)
    try {
      expect(store.contextReceipt('old')).toBeNull()
      expect(store.contextReceipt('old', 'old-stage')).toBeNull()
    } finally { store.close() }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('preserves the v80 change baselines and opens per-project anchors after a restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'conclave-anchor-migration-'))
  const file = join(root, 'conclave.db')
  const db = new DatabaseSync(file)
  const start = 'a'.repeat(40)
  const anchor = { repositoryPath: '/repo', isWorktree: true, startCommit: start, anchorCommit: 'b'.repeat(40) }
  try {
    migrateCoreDatabase(db, 80)
    db.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, project_paths, project_starts, managed_workspace, created_at, updated_at)
      VALUES ('old', 'Old line', 0, 'claude', '/checkout', '["/checkout"]', ?, 0, 1, 1)`).run(JSON.stringify({ '/checkout': start }))
    migrateCoreDatabase(db)
    const store = new ConversationStore(file)
    try {
      expect(store.projectAnchor('old', '/checkout')).toBeUndefined()
      expect(store.projectStarts('old')).toEqual({ '/checkout': start })
      store.setProjectAnchor('old', '/checkout', anchor)
    } finally { store.close() }
    migrateCoreDatabase(db)
    const reopened = new ConversationStore(file)
    try {
      expect(reopened.projectAnchor('old', '/checkout')).toEqual(anchor)
      expect(reopened.projectStarts('old')).toEqual({ '/checkout': start })
      reopened.delete('old')
      expect(reopened.projectAnchor('old', '/checkout')).toBeUndefined()
    } finally { reopened.close() }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('upgrades v81 with one durable catalog per agent and account', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 81)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='agent_catalogs'").get()).toBeUndefined()
    migrateCoreDatabase(db)
    expect(db.prepare("SELECT name, type, pk FROM pragma_table_info('agent_catalogs') ORDER BY cid").all()).toEqual([
      { name: 'agent', type: 'TEXT', pk: 1 }, { name: 'account', type: 'TEXT', pk: 2 },
      { name: 'data', type: 'TEXT', pk: 0 }, { name: 'updated_at', type: 'INTEGER', pk: 0 }
    ])
    db.prepare('INSERT INTO agent_catalogs VALUES (?, ?, ?, ?)').run('pi', 'default', '{"models":[]}', 123)
    migrateCoreDatabase(db)
    expect(db.prepare('SELECT updated_at FROM agent_catalogs').get()).toEqual({ updated_at: 123 })
  } finally { db.close() }
})

it('preserves native Auto for existing Antigravity Lines across the permission split', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 82)
    const insert = db.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at, chat_options)
      VALUES (?, 'Existing', 0, ?, '/repo', 0, 1, 1, ?)`)
    const legacy = { permissionMode: 'bypass', allowBypass: true, antigravity: { model: 'gemini' } }
    insert.run('agy', 'antigravity', JSON.stringify(legacy))
    insert.run('other', 'kimi', JSON.stringify(legacy))
    migrateCoreDatabase(db)
    const read = (id: string) => JSON.parse(String(db.prepare('SELECT chat_options FROM conversations WHERE id = ?').get(id)?.chat_options))
    expect(read('agy')).toEqual({ ...legacy, permissionMode: 'auto' })
    expect(read('other')).toEqual(legacy)
    insert.run('new', 'antigravity', JSON.stringify(legacy))
    migrateCoreDatabase(db)
    expect(read('new')).toEqual(legacy)
  } finally { db.close() }
})
