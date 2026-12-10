import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConversationInitialMessage } from '@conclave/protocol'
import { CoreDatabase, MIGRATIONS, migrateCoreDatabase } from './core-database'
import { HistoricalWorkbenchRows } from '../test/historical-workbench-rows'
import { applyLegacyMigrations } from './legacy-database'
import { ProjectRegistry } from './project-registry'
import { HistoricalConversationStore as ConversationStore } from '../test/legacy-conversation-fixture'
import { AgentRunStore } from './agent-run-store'

describe('historical database migrations', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'conclave-store-'))
    file = path.join(dir, 'conclave.db')
  })

  function oldTasks(...titles: string[]) {
    const db = new DatabaseSync(file)
    migrateCoreDatabase(db, 72)
    const insert = db.prepare("INSERT INTO tasks(id,title,details,status,created_at,updated_at) VALUES (?,?,'','pending',1,2)")
    for (const title of titles) insert.run(title, title)
    return db
  }

  afterEach(() => {
    const upgraded = new CoreDatabase(file)
    try {
      const db = upgraded.database()
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(81)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(db.prepare('SELECT COUNT(*) AS n FROM _legacy_tasks').get()?.n)
        .toBe(db.prepare('SELECT COUNT(*) AS n FROM matters').get()?.n)
    } finally { upgraded.close() }
    rmSync(dir, { recursive: true, force: true })
  })

  it('adds artifact ownership without changing previously captured native sessions', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('conversation_native_sessions ADD COLUMN artifacts'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    // Rows as that schema had them: today's store reads columns it did not have yet.
    const id = randomUUID()
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, 'Old chat', 0, 'antigravity', '/project', 0, 1, 1)`).run(id)
    const native = { id: 'old', root: '/history', locator: '/history/brain/old', cwd: '/project' }
    raw.prepare('INSERT INTO conversation_native_sessions (conversation_id,agent,provider_session_id,cwd,native) VALUES (?,?,?,?,?)')
      .run(id, 'antigravity', 'old', '/project', JSON.stringify(native))
    raw.close()
    const migrated = new CoreDatabase(file)
    const kept = new ConversationStore(file)
    try {
      expect(kept.nativeSessions([id])).toEqual([{ agent: 'antigravity', providerSessionId: 'old', session: native }])
      kept.rememberNativeTarget(id, 'antigravity', 'old', '/project', 'new', '/history', [{ root: '/new/brain', locator: '/new/brain/old' }])
      expect(kept.nativeSessions([id])[0]?.session.artifacts).toHaveLength(2)
    } finally { kept.close(); migrated.close() }
  })

  it('upgrades old conversations and retains the first message and delivery state across restarts', () => {
    const id = '17cbb637-5668-4f53-9424-4449f2a2d63b'
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN initial_message'))
    expect(upgrade).toBeGreaterThan(0)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, 'Existing chat', 0, 'claude', '/code/app', 0, 1, 1)`).run(id)
    raw.close()

    new CoreDatabase(file).close()
    const message: ConversationInitialMessage = {
      ref: '25cbe507-eb46-49d3-8a6b-a07f7d7f452c',
      text: 'Inspect app.ts',
      images: [{ id: `${'a'.repeat(64)}.png`, width: 640, height: 480 }],
      references: [{ start: 8, end: 14, target: { kind: 'file', path: '/code/app/app.ts', relative: 'app.ts' } }],
      at: 10,
      phase: 'accepted',
      error: null
    }
    const conversations = new ConversationStore(file, () => 20)
    expect(conversations.get(id)).toMatchObject({ title: 'Existing chat', updatedAt: 1, initialMessage: undefined })
    expect(conversations.setInitialMessage(id, message)).toMatchObject({ updatedAt: 20, initialMessage: message })
    conversations.close()

    new CoreDatabase(file).close()
    const accepted = new ConversationStore(file, () => 30)
    expect(accepted.list()).toEqual([expect.objectContaining({ id, initialMessage: message })])
    accepted.setInitialMessage(id, { ...message, phase: 'sending' })
    accepted.close()

    const sending = new ConversationStore(file, () => 40)
    expect(sending.get(id)).toMatchObject({ updatedAt: 30, initialMessage: { ...message, phase: 'sending' } })
    const uncertain: ConversationInitialMessage = { ...message, phase: 'uncertain', error: 'Connection lost before acknowledgment' }
    sending.setInitialMessage(id, uncertain)
    sending.close()

    const reopened = new ConversationStore(file)
    expect(reopened.get(id)).toMatchObject({ updatedAt: 40, initialMessage: uncertain })
    reopened.close()
  })

  it('keeps summaries enabled for existing group chats when the preference is introduced', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN summarize'))
    expect(upgrade).toBeGreaterThan(0)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.exec("INSERT INTO discussions (id,title,topic,chair_id,max_rounds,state,created_at,updated_at) VALUES ('group','Kept group','Topic','chair',1,'done',1,1)")
    raw.close()
    const store = new CoreDatabase(file)
    store.close()
    const migrated = new DatabaseSync(file)
    try {
      expect(migrated.prepare('SELECT title, summarize FROM _legacy_discussions').get()).toMatchObject({ title: 'Kept group', summarize: 1 })
      expect(migrated.prepare('SELECT state FROM _legacy_discussions').get()?.state).toBe('done')
    } finally { migrated.close() }
    const reopened = new CoreDatabase(file)
    reopened.close()
    const kept = new DatabaseSync(file)
    try { expect(kept.prepare('SELECT summarize FROM _legacy_discussions').get()?.summarize).toBe(1) } finally { kept.close() }
  })

  it('upgrades a version-1 database: the repo moves to its own table', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, 1))
    const insert = raw.prepare(
      `INSERT INTO tasks (id, title, details, status, repo_path, worktree_path, branch, created_at, updated_at)
       VALUES (?, ?, '', ?, ?, ?, ?, 0, 0)`
    )
    insert.run('t1', 'pending', 'pending', null, null, null)
    insert.run('t2', 'pending', 'pending', '/code/app', null, null)
    insert.run('t3', 'done', 'done', '/code/app', '/wt/app/t3', 'conclave/t3')
    raw.close()

    const store = new CoreDatabase(file)
    const projects = new ProjectRegistry(file)
    expect(projects.recent()).toEqual(['/code/app'])
    projects.close()
    const catalog = new HistoricalWorkbenchRows(store.database())
    expect(catalog.matters('default').map(row => row.stage).sort()).toEqual(['done', 'pending', 'pending'])
    expect(catalog.resources('default').map(row => row.uriOrPath)).toEqual(['/code/app'])
    expect(store.database().prepare('SELECT task_id, path, worktree_path, branch FROM _legacy_task_repos ORDER BY task_id').all()).toEqual([
      { task_id: 't2', path: '/code/app', worktree_path: null, branch: null },
      { task_id: 't3', path: '/code/app', worktree_path: '/wt/app/t3', branch: 'conclave/t3' }
    ])
    store.close()
  })

  it('stores repos in order and dependencies alongside', () => {
    const old = oldTasks('A', 'B')
    old.exec("INSERT INTO task_repos(task_id,position,path) VALUES ('B',0,'/z'),('B',1,'/a')")
    old.exec("INSERT INTO task_dependencies(task_id,depends_on) VALUES ('B','A')")
    old.close()
    const upgraded = new CoreDatabase(file)
    const db = upgraded.database()
    expect(db.prepare("SELECT path FROM _legacy_task_repos WHERE task_id='B' ORDER BY position").all()).toEqual([{ path: '/z' }, { path: '/a' }])
    expect(db.prepare("SELECT task_id FROM _legacy_task_dependencies WHERE depends_on='A'").all()).toEqual([{ task_id: 'B' }])
    const catalog = new HistoricalWorkbenchRows(db)
    const matter = catalog.matters('default').find(row => row.title === 'B')!
    expect(matter.resourceIds.map(id => catalog.resource(id).uriOrPath)).toEqual(['/z', '/a'])
    upgraded.close()
  })

  it('preserves both enabled and disabled legacy auto-run flags on restart', () => {
    const old = oldTasks('manual', 'automatic')
    expect(old.prepare("SELECT auto_run FROM tasks WHERE id='automatic'").get()?.auto_run).toBe(0)
    old.exec("UPDATE tasks SET auto_run=1 WHERE id='automatic'")
    old.close()
    for (let attempt = 0; attempt < 2; attempt++) {
      const db = new CoreDatabase(file)
      expect(db.database().prepare('SELECT id, auto_run FROM _legacy_tasks ORDER BY id').all()).toEqual([
        { id: 'automatic', auto_run: 1 }, { id: 'manual', auto_run: 0 }
      ])
      expect(new HistoricalWorkbenchRows(db.database()).matters('default')).toHaveLength(2)
      db.close()
    }
  })

  it.each(['auto-run', 'session-imports'])('upgrades the development version 50 with %s without losing records', (feature) => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, [...MIGRATIONS.slice(0, 49), MIGRATIONS[feature === 'auto-run' ? 49 : 50] ?? ''])
    raw.exec("INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES ('task', 'Kept task', 'pending', 1, 1)")
    if (feature === 'auto-run') raw.exec("UPDATE tasks SET auto_run = 1 WHERE id = 'task'")
    raw.exec("INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at) VALUES ('conversation', 'Imported conversation', 0, 'claude', '/code/app', 0, 1, 1)")
    if (feature === 'session-imports') {
      raw.exec("INSERT INTO session_imports (agent, provider_session_id, conversation_id, imported_through, source_modified_at) VALUES ('claude', 'external-session', 'conversation', 10, 20)")
    }
    raw.close()

    const store = new CoreDatabase(file)
    expect(store.database().prepare("SELECT title, auto_run FROM _legacy_tasks WHERE id='task'").get())
      .toEqual({ title: 'Kept task', auto_run: Number(feature === 'auto-run') })
    store.close()

    const schema = new DatabaseSync(file)
    expect(schema.prepare('PRAGMA user_version').get()?.user_version).toBe(81)
    expect(schema.prepare('SELECT title FROM conversations').get()?.title).toBe('Imported conversation')
    expect(schema.prepare('SELECT * FROM session_imports').all()).toEqual(feature === 'session-imports' ? [{
      agent: 'claude', provider_session_id: 'external-session', conversation_id: 'conversation', imported_through: 10, source_modified_at: 20
    }] : [])
    schema.close()

    const reopened = new CoreDatabase(file)
    expect(reopened.database().prepare("SELECT auto_run FROM _legacy_tasks WHERE id='task'").get()?.auto_run).toBe(Number(feature === 'auto-run'))
    reopened.close()
  })

  it('imports external issue references and archives malformed source data verbatim', () => {
    const old = oldTasks('valid', 'malformed')
    const source = { provider: 'jira', instance: 'team', name: 'Jira', key: 'PROJ-1', url: 'https://example.org/PROJ-1' }
    const update = old.prepare('UPDATE tasks SET source=? WHERE id=?')
    update.run(JSON.stringify(source), 'valid')
    update.run('{not json', 'malformed')
    old.close()
    const upgraded = new CoreDatabase(file)
    const matters = new HistoricalWorkbenchRows(upgraded.database()).matters('default')
    expect(matters.find(row => row.title === 'valid')?.externalRef).toMatchObject({ connectorId: 'jira/team', externalKey: 'PROJ-1', url: source.url })
    expect(matters.find(row => row.title === 'malformed')?.externalRef).toBeNull()
    expect(upgraded.database().prepare("SELECT source FROM _legacy_tasks WHERE id='malformed'").get()?.source).toBe('{not json')
    upgraded.close()
  })

  it('drops what the terminal view left: tasks run there with their runs, terminal stages, and conversations with no other', () => {
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA foreign_keys = ON')
    const dropTerminal = MIGRATIONS.findIndex((sql) => sql.includes('DROP COLUMN output_offset'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, dropTerminal))
    const task = raw.prepare("INSERT INTO tasks (id, title, status, agent, session_id, created_at, updated_at) VALUES (?, ?, ?, 'claude', ?, 0, 0)")
    task.run('terminal-done', 'Ran in a terminal', 'done', 'pty-1')
    task.run('refined', 'Only refined', 'pending', null)
    task.run('chat-task', 'Ran in its chat', 'review', null)
    task.run('waits', 'Waits on the terminal one', 'pending', null)
    raw.prepare("UPDATE tasks SET refine_session_id = 'pty-2', proposal = '{}' WHERE id = 'refined'").run()
    raw.prepare("INSERT INTO task_dependencies (task_id, depends_on) VALUES ('waits', 'terminal-done')").run()
    raw.prepare("INSERT INTO task_repos (task_id, position, path, worktree_path) VALUES ('terminal-done', 0, '/code/app', '/wt/app')").run()
    const runRow = raw.prepare("INSERT INTO agent_runs (id, task_id, kind, view, agent, started_at) VALUES (?, ?, 'run', ?, 'claude', 0)")
    runRow.run('terminal-run', 'terminal-done', 'terminal')
    runRow.run('chat-run', 'chat-task', 'chat')
    const conversation = raw.prepare("INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, session_id, created_at, updated_at, task_id) VALUES (?, ?, 0, 'claude', '/code/app', 0, ?, 0, 0, ?)")
    conversation.run('11111111-1111-4111-8111-111111111111', 'Terminal only', null, null)
    conversation.run('22222222-2222-4222-8222-222222222222', 'Terminal, then chat', 'pty-3', null)
    conversation.run('33333333-3333-4333-8333-333333333333', 'The task chat', null, 'chat-task')
    const stage = raw.prepare("INSERT INTO conversation_stages (id, conversation_id, agent, session_id, started_at, mode) VALUES (?, ?, 'claude', ?, ?, ?)")
    stage.run('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', null, 1, 'tui')
    stage.run('aaaaaaaa-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', null, 1, 'chat')
    stage.run('aaaaaaaa-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'pty-3', 2, 'tui')
    stage.run('aaaaaaaa-0000-4000-8000-000000000004', '33333333-3333-4333-8333-333333333333', null, 1, 'chat')
    raw.prepare("INSERT INTO conversation_messages (conversation_id, stage_id, role, agent, text, event_key, complete, created_at) VALUES ('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-0000-4000-8000-000000000003', 'user', 'claude', 'hi', 'u1', 1, 0)").run()
    raw.close()

    const store = new CoreDatabase(file)
    const conversations = new ConversationStore(file)
    const runs = new AgentRunStore(file)
    expect(store.database().prepare('SELECT id FROM _legacy_tasks ORDER BY id').all().map(row => row.id)).toEqual(['chat-task', 'refined', 'waits'])
    expect(store.database().prepare("SELECT depends_on FROM _legacy_task_dependencies WHERE task_id='waits'").all()).toEqual([])
    expect(runs.list().map((each) => each.id)).toEqual(['chat-run'])
    expect(conversations.list().map((each) => [each.title, each.sessionId]).sort()).toEqual([['Terminal, then chat', null], ['The task chat', null]])
    expect(conversations.stages('22222222-2222-4222-8222-222222222222').map((each) => each.id)).toEqual(['aaaaaaaa-0000-4000-8000-000000000002'])
    expect(conversations.messages('22222222-2222-4222-8222-222222222222')).toEqual([])
    const schema = new DatabaseSync(file)
    const columns = (table: string) => schema.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row) => String(row.name))
    expect(columns('_legacy_tasks').filter((name) => ['session_id', 'refine_session_id', 'proposal', 'previous_details', 'last_exit'].includes(name))).toEqual([])
    expect(columns('conversations')).not.toContain('output_offset')
    expect(columns('conversation_stages')).not.toContain('mode')
    expect(columns('agent_runs').filter((name) => name === 'view' || name === 'exit_code')).toEqual([])
    schema.close()
    runs.close()
    conversations.close()
    store.close()
  })

  it('moves the usage-limit resumes still waiting over to scheduled runs, and drops the ones turned off', () => {
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA foreign_keys = ON')
    const fold = MIGRATIONS.findIndex((sql) => sql.includes('FROM conversation_usage_limits l'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, fold))
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 'Payments', 0, 'claude', '/code/app', 0, 0, 0)`).run()
    raw.prepare(`INSERT INTO scheduled_runs (id, target, title, agent, position, status, created_at, updated_at)
      VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '{"kind":"task","taskId":"t1"}', 'Night', 'claude', 3, 'waiting', 0, 0)`).run()
    const limit = raw.prepare(`INSERT INTO conversation_usage_limits (id, conversation_id, stage_id, item_id, agent, resets_at, continue_at, auto_continue, status, attempts, error, created_at, updated_at)
      VALUES (?, '11111111-1111-4111-8111-111111111111', ?, ?, 'claude', ?, ?, ?, ?, ?, ?, ?, ?)`)
    limit.run('bbbbbbbb-0000-4000-8000-000000000001', 'stage-1', 'limit:1', 1000, 1005, 1, 'waiting', 0, null, 10, 10)
    limit.run('bbbbbbbb-0000-4000-8000-000000000002', 'stage-2', 'limit:2', null, 2000, 1, 'retrying', 1, 'spawn failed', 20, 20)
    limit.run('bbbbbbbb-0000-4000-8000-000000000003', 'stage-3', 'limit:3', 3000, null, 0, 'waiting', 0, null, 30, 30)
    limit.run('bbbbbbbb-0000-4000-8000-000000000004', 'stage-4', 'limit:4', 4000, null, 1, 'continued', 0, null, 40, 40)
    raw.close()

    new CoreDatabase(file).close()
    const schema = new DatabaseSync(file)
    const runs = schema.prepare('SELECT id, target, title, agent, not_before AS notBefore, check_at AS checkAt, resets_at AS resetsAt, position, status, attempts, error FROM scheduled_runs ORDER BY position').all()
    expect(runs).toEqual([
      expect.objectContaining({ id: 'aaaaaaaa-0000-4000-8000-000000000001', position: 3 }),
      expect.objectContaining({
        id: 'bbbbbbbb-0000-4000-8000-000000000001', title: 'Payments', agent: 'claude', notBefore: 6000, checkAt: 1005, resetsAt: 1000, position: 4, status: 'waiting', attempts: 0, error: null,
        target: JSON.stringify({ kind: 'resume', conversationId: '11111111-1111-4111-8111-111111111111', stageId: 'stage-1', itemId: 'limit:1' })
      }),
      expect.objectContaining({ id: 'bbbbbbbb-0000-4000-8000-000000000002', notBefore: null, checkAt: 2000, position: 5, status: 'starting', attempts: 1, error: 'spawn failed' })
    ])
    expect(schema.prepare("SELECT name FROM sqlite_master WHERE name = 'conversation_usage_limits'").all()).toEqual([])
    schema.close()
  })

  it('keeps a task plan in its archive and exposes the linked conversation through its work run', () => {
    const old = oldTasks('Chat me')
    const plan = { markdown: '1. Do it', agent: 'claude', approved: false, stageId: 's', requestId: 'r', createdAt: 5 }
    old.prepare('UPDATE tasks SET plan=?').run(JSON.stringify(plan))
    const chatId = randomUUID()
    old.prepare(`INSERT INTO conversations(id,title,title_locked,agent,workspace_path,managed_workspace,task_id,project_paths,created_at,updated_at)
      VALUES (?,'Chat me',1,'claude','/code/app',0,'Chat me','["/code/app"]',1,1)`).run(chatId)
    expect(old.prepare('SELECT task_id AS taskId, title_locked AS titleLocked FROM conversations WHERE id=?').get(chatId))
      .toMatchObject({ taskId: 'Chat me', titleLocked: 1 })
    const stageId = randomUUID()
    old.prepare("INSERT INTO conversation_stages(id,conversation_id,agent,started_at,plan_only) VALUES (?,?,'claude',1,1)").run(stageId, chatId)
    expect(old.prepare('SELECT plan_only FROM conversation_stages WHERE id=?').get(stageId)?.plan_only).toBe(1)
    old.close()
    const upgraded = new CoreDatabase(file)
    const db = upgraded.database()
    expect(JSON.parse(String(db.prepare('SELECT plan FROM _legacy_tasks').get()?.plan))).toEqual(plan)
    const catalog = new HistoricalWorkbenchRows(db)
    const matter = catalog.matters('default')[0]!
    expect(matter.title).toBe('Chat me')
    const run = catalog.runs({ spaceId: matter.spaceId, matterId: matter.id })[0]!
    expect(run.status).toBe('succeeded')
    expect(db.prepare('SELECT conversation_id FROM step_runs WHERE run_id=?').get(run.id)?.conversation_id).toBe(chatId)
    const kept = new ConversationStore(file)
    expect(kept.get(chatId)).toMatchObject({ taskId: 'Chat me', workflowManaged: true, planOnly: true })
    expect(kept.stages(chatId).map(row => row.id)).toEqual([stageId])
    kept.close()
    upgraded.close()
  })

  it('upgrades a version-7 database: Jira sources gain provider and instance, dismissals follow', () => {
    const raw = new DatabaseSync(file)
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, 7))
    raw
      .prepare(`INSERT INTO tasks (id, title, details, status, source, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, 0, 0)`)
      .run('t1', 'Bug', '旧的导入内容', JSON.stringify({ kind: 'jira', key: 'PROJ-1', url: 'https://acme.atlassian.net/browse/PROJ-1' }))
    raw.prepare('INSERT INTO dismissed_issues (kind, key, dismissed_at) VALUES (?, ?, ?)').run('jira', 'PROJ-2', 9)
    raw.close()

    const store = new CoreDatabase(file)
    const db = store.database()
    expect(new HistoricalWorkbenchRows(db).matters('default')[0]).toMatchObject({
      body: '旧的导入内容', externalRef: { connectorId: 'jira/default', externalKey: 'PROJ-1' }
    })
    expect(db.prepare("SELECT key FROM dismissed_issues WHERE provider='jira' AND instance='default'").all()).toEqual([{ key: 'PROJ-2' }])
    expect(db.prepare("SELECT key FROM dismissed_issues WHERE instance='other'").all()).toEqual([])
    store.close()
  })

  it('retains the selected project when upgrading single-project conversations', () => {
    const raw = new DatabaseSync(file)
    // Found by content, so migrations added after it keep this test valid.
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('ADD COLUMN project_paths'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, '旧会话', 0, 'claude', ?, 0, 1, 1)`)
      .run('00000000-0000-4000-8000-000000000001', '/code/project')
    raw.prepare(`INSERT INTO conversations
      (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES (?, '无项目', 0, 'codex', ?, 1, 2, 2)`)
      .run('00000000-0000-4000-8000-000000000002', '/conclave/sessions/session/workspace')
    raw.close()
    const tasks = new CoreDatabase(file)
    const conversations = new ConversationStore(file)
    expect(conversations.get('00000000-0000-4000-8000-000000000001')?.projectPaths).toEqual(['/code/project'])
    expect(conversations.get('00000000-0000-4000-8000-000000000002')?.projectPaths).toEqual([])
    conversations.close()
    tasks.close()
  })

  it('adds an empty run record to a database from before runs were kept, leaving its tasks as they were', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE agent_runs'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare("INSERT INTO tasks (id, title, details, status, agent, created_at, updated_at) VALUES ('t1', 'old', '', 'done', 'codex', 1, 1)").run()
    raw.close()
    const tasks = new CoreDatabase(file)
    const runs = new AgentRunStore(file)
    expect(new HistoricalWorkbenchRows(tasks.database()).matters('default')[0]?.stage).toBe('done')
    // Nothing is made up for work done before: which done tasks were accepted cannot be told apart.
    expect(runs.list()).toEqual([])
    runs.close()
    tasks.close()
  })

  it('gives runs and conversations their routine columns, empty on what was there before, and keeps one run per occurrence', () => {
    const raw = new DatabaseSync(file)
    const upgrade = MIGRATIONS.findIndex((sql) => sql.includes('CREATE TABLE routines'))
    applyLegacyMigrations(raw, MIGRATIONS.slice(0, upgrade))
    raw.prepare(`INSERT INTO scheduled_runs (id, target, title, agent, position, status, created_at, updated_at)
      VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '{"kind":"task","taskId":"t1"}', 'Night', 'claude', 1, 'waiting', 0, 0)`).run()
    raw.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, managed_workspace, created_at, updated_at)
      VALUES ('11111111-1111-4111-8111-111111111111', 'Payments', 0, 'claude', '/code/app', 0, 0, 0)`).run()
    raw.close()

    new CoreDatabase(file).close()
    const schema = new DatabaseSync(file)
    expect(Number(schema.prepare('PRAGMA user_version').get()?.user_version)).toBe(81)
    expect(schema.prepare('SELECT routine_id AS routineId, due_at AS dueAt, finished_at AS finishedAt, outcome, seen_at AS seenAt FROM scheduled_runs').get())
      .toEqual({ routineId: null, dueAt: null, finishedAt: null, outcome: null, seenAt: null })
    const occurrence = schema.prepare(`INSERT OR IGNORE INTO scheduled_runs (id, target, title, agent, position, status, routine_id, due_at, created_at, updated_at)
      VALUES (?, '{"kind":"routine","routineId":"bbbbbbbb-0000-4000-8000-000000000001"}', 'Daily', 'claude', 2, 'waiting', 'bbbbbbbb-0000-4000-8000-000000000001', 1000, 0, 0)`)
    expect(occurrence.run('aaaaaaaa-0000-4000-8000-000000000002').changes).toBe(1)
    expect(occurrence.run('aaaaaaaa-0000-4000-8000-000000000003').changes).toBe(0)
    schema.close()

    const conversations = new ConversationStore(file)
    expect(conversations.get('11111111-1111-4111-8111-111111111111')?.routineId).toBeNull()
    const opened = conversations.create('codex', '/code/app', ['/code/app'], '22222222-2222-4222-8222-222222222222', {}, null, { id: 'bbbbbbbb-0000-4000-8000-000000000001', title: '日报 · 10月4日 09:00' })
    expect(opened).toMatchObject({ routineId: 'bbbbbbbb-0000-4000-8000-000000000001', title: '日报 · 10月4日 09:00', titleLocked: true })
    expect(conversations.list().filter(row => row.routineId === opened.routineId).map(row => row.id)).toEqual([opened.id])
    expect(conversations.get(opened.id)?.routineId).toBe('bbbbbbbb-0000-4000-8000-000000000001')
    conversations.close()
  })

  it('keeps the issue a conversation looks into, and reads an unreadable one as none', () => {
    new CoreDatabase(file).close()
    const conversations = new ConversationStore(file)
    const id = '33333333-3333-4333-8333-333333333333'
    expect(conversations.create('claude', '/code/app', ['/code/app'], id).source).toBeNull()
    const issue = { provider: 'github', instance: 'default', name: 'GitHub', key: 'acme/app#12', url: 'https://github.com/acme/app/issues/12' }
    conversations.setSource(id, issue)
    expect(conversations.get(id)?.source).toEqual(issue)
    conversations.close()
    const raw = new DatabaseSync(file)
    raw.prepare('UPDATE conversations SET source = ? WHERE id = ?').run('{"provider":', id)
    raw.close()
    const reopened = new ConversationStore(file)
    expect(reopened.get(id)?.source).toBeNull()
    reopened.close()
  })

  it('exposes the latest non-null providerSessionId on Conversation when recorded on a stage', () => {
    new CoreDatabase(file).close()
    const conversations = new ConversationStore(file)
    const id = '44444444-4444-4444-8444-444444444444'
    const created = conversations.create('antigravity', '/code/app', ['/code/app'], id)
    expect(created.providerSessionId).toBeUndefined()
    const stage = conversations.startStage(id, 'antigravity', null, 0)
    conversations.setProviderSession(stage.id, 'dfd164ec-2ebf-4623-8400-51e4627faaad')
    expect(conversations.get(id)?.providerSessionId).toBe('dfd164ec-2ebf-4623-8400-51e4627faaad')
    conversations.close()
  })
})
