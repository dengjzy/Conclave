import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { NativeArtifact, NativeSession, NativeSessionTarget, mergeNativeArtifacts, mergeNativeSessions, nativeSessionArtifacts } from './native-session'
import { ProjectGitAnchor } from './project-git-anchor'
import { runInTransaction } from './sqlite-transaction'
import { ConversationDeletionJob } from './conversation-deletion'
import { peerLineParentId } from './peer-line-origin'
import { ToolSelection, AgentKind, AgentProfile, ChatCatalog, Conversation, ContextReceipt, ConversationInitialMessage, ConversationMessage, ConversationStage, ModelProviderId, ProviderRoute, TaskSource, type PeerCliTarget } from '@conclave/protocol'

const lastEnded = (column: string) => `(SELECT ${column} FROM conversation_stages
  WHERE conversation_id = conversations.id AND ended_at IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1)`
const FREE_CONVERSATION = `task_id IS NULL AND routine_id IS NULL AND discussion_id IS NULL AND squad_run_id IS NULL
  AND helper_of IS NULL AND parent_conversation_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM step_runs WHERE conversation_id = conversations.id)`
const SELECT = `SELECT id, title, title_locked AS titleLocked, agent, workspace_path AS workspacePath,
  project_paths AS projectPaths, reference_paths AS referencePaths,
  managed_workspace AS managedWorkspace, session_id AS sessionId, created_at AS createdAt,
  updated_at AS updatedAt, ${lastEnded('exit_code')} AS lastExitCode, ${lastEnded('ended_at')} AS lastExitAt,
  (SELECT provider_session_id FROM conversation_stages WHERE conversation_id = conversations.id AND provider_session_id IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1) AS providerSessionId,
  (SELECT plan_only FROM conversation_stages WHERE conversation_id = conversations.id ORDER BY started_at DESC, rowid DESC LIMIT 1) AS planOnly,
  EXISTS(SELECT 1 FROM step_runs WHERE conversation_id = conversations.id) AS workflowManaged,
  task_id AS taskId, pinned_at AS pinnedAt, archived_at AS archivedAt, routine_id AS routineId, forked_from_id AS forkedFromId,
  discussion_id AS discussionId, squad_run_id AS squadRunId, workspace_read_only AS workspaceReadOnly, helper_of AS helperOf, source,
  agent_profile AS profile, parent_conversation_id AS parentConversationId, agent_call_id AS agentCallId,
  mcp_servers AS mcpServers, space_id AS spaceId, preferred_account AS preferredAccount,
  model_provider AS modelProvider, initial_message AS initialMessage, line_metadata AS lineMetadata
  FROM conversations`
const STAGE_SELECT = `SELECT id, conversation_id AS conversationId, agent, provider_session_id AS providerSessionId,
  session_id AS sessionId, received_sequence AS receivedSequence, started_at AS startedAt,
  ended_at AS endedAt, exit_code AS exitCode, plan_only AS planOnly, provider_route AS route, account FROM conversation_stages`
const MESSAGE_SELECT = `SELECT sequence, conversation_id AS conversationId, stage_id AS stageId,
  role, agent, text, event_key AS eventKey, complete, created_at AS createdAt FROM conversation_messages`

// A model and effort name one agent's catalog, so each agent keeps its own; the permission mode
// and the bypass allowance are the conversation's.
const AgentChoice = z.object({ model: z.string().optional(), effort: z.string().optional(), agentPreset: z.string().optional() })
const ChatOptions = z.object({
  permissionMode: z.string().optional(),
  allowBypass: z.boolean().optional()
}).and(z.partialRecord(AgentKind, AgentChoice)).catch({})
export type ChatOptions = z.infer<typeof ChatOptions>

const LineMetadata = Conversation.pick({ lineEntry: true, origin: true, draftText: true, peerCliEnabled: true, peerCliTargets: true })
export type LineCreation = z.infer<typeof LineMetadata> & { title?: string }

// A session an agent ran outside Conclave, as it was imported: through its record of this time, from
// its file as it stood at the other.
const SessionImport = z.object({ agent: AgentKind, sessionId: z.string(), conversationId: z.string(), importedThrough: z.number(), sourceModifiedAt: z.number() })
export type SessionImport = z.infer<typeof SessionImport>

// An unreadable source is dropped rather than losing the conversation with it.
function source(raw: unknown): TaskSource | null {
  return parsedJson(raw, TaskSource)
}

function parsedJson<T>(raw: unknown, schema: z.ZodType<T>): T | null {
  if (typeof raw !== 'string') return null
  try {
    return schema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

function conversation(row: Record<string, unknown>): Conversation {
  const { lastExitCode, lastExitAt, providerSessionId, lineMetadata, modelProvider, ...rest } = row
  const references: unknown = JSON.parse(String(row.referencePaths ?? '[]'))
  return Conversation.parse({ ...rest,
    ...parsedJson(lineMetadata, LineMetadata),
    modelProvider: modelProvider == null ? null : ModelProviderId.safeParse(modelProvider).data ?? 'unreadable',
    ...(typeof providerSessionId === 'string' && providerSessionId ? { providerSessionId } : {}),
    workflowManaged: Boolean(row.workflowManaged), profile: parsedJson(row.profile, AgentProfile), source: source(row.source), projectPaths: JSON.parse(String(row.projectPaths)),
    mcpServers: parsedJson(row.mcpServers, z.array(z.string())) ?? undefined,
    referencePaths: Array.isArray(references) && references.length ? references : undefined,
    initialMessage: row.initialMessage == null ? undefined : ConversationInitialMessage.parse(JSON.parse(String(row.initialMessage))),
    titleLocked: Boolean(row.titleLocked), managedWorkspace: Boolean(row.managedWorkspace), planOnly: Boolean(row.planOnly), workspaceReadOnly: Boolean(row.workspaceReadOnly),
    lastExit: lastExitAt === null ? null : { code: lastExitCode, at: lastExitAt } })
}
// An unreadable route is kept as an unknown provider's rather than as the agent's own account, so
// a session opened on it is never resumed elsewhere.
const UNREADABLE_ROUTE: ProviderRoute = { providerId: 'unreadable', name: '', wire: 'anthropic', baseUrl: '', anthropic: null, key: 'unreadable', models: [], defaultModel: '', smallModel: '' }

function stage(row: Record<string, unknown>): ConversationStage {
  const route = row.route == null ? null : parsedJson(row.route, ProviderRoute) ?? UNREADABLE_ROUTE
  return ConversationStage.parse({ ...row, planOnly: Boolean(row.planOnly), route })
}
function message(row: Record<string, unknown>): ConversationMessage {
  return ConversationMessage.parse({ ...row, complete: Boolean(row.complete) })
}

export class ConversationStore {
  protected readonly db: DatabaseSync

  constructor(file: string, private readonly now: () => number = () => Date.now()) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON')
  }

  close(): void { this.db.close() }

  list(): Conversation[] {
    return this.db.prepare(`${SELECT} ORDER BY updated_at DESC`).all().map(conversation)
  }

  helper(parentId: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE helper_of = ?`).get(parentId)
    return row ? conversation(row) : null
  }

  get(id: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id)
    return row ? conversation(row) : null
  }

  create(
    agent: AgentKind,
    workspacePath: string,
    projectPaths: readonly string[],
    id: string = randomUUID(),
    projectStarts: Record<string, string> = {},
    helperOf: string | null = null,
    line: LineCreation & { projectAnchors?: Record<string, ProjectGitAnchor> } = {}
  ): Conversation {
    const now = this.now()
    const { title, lineEntry, origin, draftText, peerCliEnabled, peerCliTargets, projectAnchors = {} } = line
    const metadata = lineEntry !== undefined || origin !== undefined || draftText !== undefined || peerCliEnabled !== undefined || peerCliTargets !== undefined
      ? JSON.stringify({ lineEntry, origin, draftText, peerCliEnabled, peerCliTargets }) : null
    runInTransaction(this.db, () => {
      const starts = { ...projectStarts }
      for (const [project, anchor] of Object.entries(projectAnchors)) {
        if (anchor.startCommit) starts[project] ??= anchor.startCommit
      }
      this.db.prepare(`INSERT INTO conversations
        (id, title, title_locked, agent, workspace_path, project_paths, project_starts, managed_workspace, helper_of, line_metadata, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, title ?? (helperOf ? '小助手' : '新会话'), Number(title !== undefined || helperOf !== null), agent, workspacePath,
        JSON.stringify(projectPaths), JSON.stringify(starts), Number(projectPaths.length === 0), helperOf, metadata, now, now)
      for (const [project, anchor] of Object.entries(projectAnchors)) this.setProjectAnchor(id, project, anchor)
    })
    return this.get(id)!
  }

  // The user's MCP servers this conversation's agents may use, by name; null when it picks none
  // of its own and they get every server the agent may use.
  setMcpServers(id: string, names: readonly string[] | null): void {
    this.db.prepare('UPDATE conversations SET mcp_servers = ? WHERE id = ?').run(names === null ? null : JSON.stringify(names), id)
  }

  setToolSelection(id: string, selection: ToolSelection | null) {
    if (selection) this.db.prepare('INSERT OR REPLACE INTO conversation_tool_selection(conversation_id,selection) VALUES(?,?)').run(id, JSON.stringify(selection))
    else this.db.prepare('DELETE FROM conversation_tool_selection WHERE conversation_id=?').run(id)
  }

  toolSelection(id: string) {
    const row = this.db.prepare('SELECT selection FROM conversation_tool_selection WHERE conversation_id=?').get(id)
    return parsedJson(row?.selection, ToolSelection)
  }

  setSpace(id: string, spaceId: string, preferredAccount: string | null = null): void {
    this.db.prepare('UPDATE conversations SET space_id = ?, preferred_account = ? WHERE id = ?').run(spaceId, preferredAccount, id)
  }

  setWorkspaceReadOnly(id: string, readOnly: boolean): void {
    this.db.prepare('UPDATE conversations SET workspace_read_only = ? WHERE id = ?').run(Number(readOnly), id)
  }

  setInitialMessage(id: string, message: ConversationInitialMessage): Conversation {
    this.db.prepare(`UPDATE conversations SET initial_message = ?, updated_at = ?,
      line_metadata = CASE WHEN json_valid(line_metadata) THEN json_remove(line_metadata, '$.draftText') ELSE line_metadata END
      WHERE id = ?`)
      .run(JSON.stringify(ConversationInitialMessage.parse(message)), this.now(), id)
    return this.get(id)!
  }

  clearLineDraft(id: string): Conversation {
    this.db.prepare(`UPDATE conversations SET line_metadata = json_remove(line_metadata, '$.draftText') WHERE id = ?`).run(id)
    return this.get(id)!
  }

  setPeerCli(id: string, enabled: boolean, targets?: readonly PeerCliTarget[] | null): Conversation {
    const targetUpdate = targets === undefined ? '' : ", '$.peerCliTargets', json(?)"
    this.db.prepare(`UPDATE conversations SET line_metadata = json_set(
      CASE WHEN json_type(CASE WHEN json_valid(line_metadata) THEN line_metadata END) = 'object' THEN line_metadata ELSE '{}' END,
      '$.peerCliEnabled', json(?)${targetUpdate}) WHERE id = ?`)
      .run(JSON.stringify(enabled), ...(targets === undefined ? [] : [JSON.stringify(targets)]), id)
    return this.get(id)!
  }

  // Once, as it is created: a conversation stays on the provider it was started on.
  setForkedFrom(id: string, sourceId: string): void {
    this.db.prepare('UPDATE conversations SET forked_from_id = ? WHERE id = ?').run(sourceId, id)
  }

  // Where a task's agent works changes between stages: its projects while it only plans, its
  // worktrees once it runs.
  moveWorkspace(id: string, workspacePath: string, projectPaths: readonly string[], referencePaths: readonly string[] = []): Conversation {
    this.db.prepare('UPDATE conversations SET workspace_path = ?, project_paths = ?, managed_workspace = ?, reference_paths = ? WHERE id = ?')
      .run(workspacePath, JSON.stringify(projectPaths), Number(projectPaths.length === 0), JSON.stringify(referencePaths), id)
    return this.get(id)!
  }

  // Folders the agent may read but never edit (Conversation.referencePaths).
  setReferencePaths(id: string, referencePaths: readonly string[]): void {
    this.db.prepare('UPDATE conversations SET reference_paths = ? WHERE id = ?').run(JSON.stringify(referencePaths), id)
  }

  // Empty for a conversation created before these were recorded.
  projectStarts(id: string): Record<string, string> {
    return this.stringMap(id, 'project_starts')
  }

  projectAnchor(id: string, project: string): ProjectGitAnchor | undefined {
    const row = this.db.prepare('SELECT data FROM conversation_project_anchors WHERE conversation_id = ? AND project_path = ?').get(id, project)
    return parsedJson(row?.data, ProjectGitAnchor) ?? undefined
  }

  // Learn the owning repository while an older checkout still exists. A concurrent turn may
  // already have saved a newer anchor, or the user may have removed the Line during the read.
  rememberLegacyAnchor(id: string, project: string, anchor: ProjectGitAnchor): void {
    this.db.prepare(`INSERT OR IGNORE INTO conversation_project_anchors (conversation_id, project_path, data)
      SELECT id, ?, ? FROM conversations WHERE id = ?`).run(project, JSON.stringify(anchor), id)
  }

  setProjectAnchor(id: string, project: string, anchor: ProjectGitAnchor, newBaseline?: string): void {
    runInTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO conversation_project_anchors (conversation_id, project_path, data) VALUES (?, ?, ?)
        ON CONFLICT(conversation_id, project_path) DO UPDATE SET data = excluded.data`).run(id, project, JSON.stringify(anchor))
      if (newBaseline) this.setProjectStart(id, project, newBaseline)
    })
  }

  recordMergedCommit(repository: string, parent: string, merged: string): void {
    this.db.prepare(`UPDATE conversation_project_anchors SET data = json_set(data, '$.mergedCommit', ?)
      WHERE json_extract(data, '$.repositoryPath') = ? AND json_extract(data, '$.anchorCommit') = ?`).run(merged, repository, parent)
  }

  // A project's changes count from here on, as after the user switched its branch.
  private setProjectStart(id: string, projectPath: string, head: string): void {
    this.db.prepare('UPDATE conversations SET project_starts = ? WHERE id = ?')
      .run(JSON.stringify({ ...this.projectStarts(id), [projectPath]: head }), id)
  }

  // The branch each project was switched to since the agent was last told, by project path.
  switchedBranches(id: string): Record<string, string> {
    return this.stringMap(id, 'switched_branches')
  }

  setSwitchedBranches(id: string, branches: Record<string, string>): void {
    this.db.prepare('UPDATE conversations SET switched_branches = ? WHERE id = ?').run(JSON.stringify(branches), id)
  }

  private stringMap(id: string, column: 'project_starts' | 'switched_branches'): Record<string, string> {
    const row = this.db.prepare(`SELECT ${column} AS value FROM conversations WHERE id = ?`).get(id)
    const parsed: unknown = JSON.parse(String(row?.value ?? '{}'))
    return typeof parsed === 'object' && parsed !== null
      ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : {}
  }

  update(
    id: string,
    patch: { title?: string; titleLocked?: boolean; agent?: AgentKind; sessionId?: string | null },
    options: { touch?: boolean } = {}
  ): Conversation {
    const entries: Array<[string, string | number | null]> = []
    if (patch.title !== undefined) entries.push(['title', patch.title])
    if (patch.titleLocked !== undefined) entries.push(['title_locked', Number(patch.titleLocked)])
    if (patch.agent !== undefined) entries.push(['agent', patch.agent])
    if (patch.sessionId !== undefined) entries.push(['session_id', patch.sessionId])
    if (entries.length) {
      const touch = options.touch ?? true
      const sql = touch
        ? `UPDATE conversations SET ${entries.map(([key]) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
        : `UPDATE conversations SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`
      this.db.prepare(sql).run(...entries.map(([, value]) => value), ...(touch ? [this.now()] : []), id)
    }
    return this.get(id)!
  }

  // Leaves updated_at alone: pinning is not activity, and would reorder the list by recency.
  setPinned(id: string, pinned: boolean): Conversation {
    this.db.prepare('UPDATE conversations SET pinned_at = ? WHERE id = ?').run(pinned ? this.now() : null, id)
    return this.get(id)!
  }

  // Leaves updated_at alone too: putting a conversation away is not activity either. Taking it out
  // is noted apart, so auto-archiving does not put it straight back.
  setArchived(id: string, archived: boolean): Conversation {
    if (archived) this.db.prepare('UPDATE conversations SET archived_at = ? WHERE id = ?').run(this.now(), id)
    else this.db.prepare('UPDATE conversations SET archived_at = NULL, restored_at = ? WHERE id = ?').run(this.now(), id)
    return this.get(id)!
  }

  // Free conversations nobody has touched since `before`, neither by activity nor by taking them out
  // of the archive: not pinned, and not a task's, a group chat's, a squad's or a helper.
  idleSince(before: number): string[] {
    return this.db.prepare(`SELECT id FROM conversations WHERE archived_at IS NULL AND pinned_at IS NULL
      AND ${FREE_CONVERSATION}
      AND MAX(updated_at, COALESCE(restored_at, 0)) < ? ORDER BY updated_at`).all(before).map((row) => String(row.id))
  }

  chatOptions(id: string): ChatOptions {
    const row = this.db.prepare('SELECT chat_options FROM conversations WHERE id = ?').get(id)
    try {
      return ChatOptions.parse(JSON.parse(String(row?.chat_options ?? '{}')))
    } catch {
      return {}
    }
  }

  setChatOptions(id: string, patch: ChatOptions): void {
    this.db.prepare('UPDATE conversations SET chat_options = ? WHERE id = ?').run(JSON.stringify({ ...this.chatOptions(id), ...patch }), id)
  }

  touch(id: string, at = this.now()): Conversation {
    this.db.prepare('UPDATE conversations SET updated_at = MAX(updated_at, ?) WHERE id = ?').run(at, id)
    return this.get(id)!
  }

  bySession(sessionId: string): Conversation | null {
    const row = this.db.prepare(`${SELECT} WHERE session_id = ?`).get(sessionId)
    return row ? conversation(row) : null
  }

  stages(id: string): ConversationStage[] {
    return this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? ORDER BY started_at, rowid`).all(id).map((row) => stage(row))
  }

  usageStages(session?: string): ConversationStage[] {
    const query = this.db.prepare(`${STAGE_SELECT}${session === undefined ? '' : ' WHERE provider_session_id = ?'} ORDER BY started_at, rowid`)
    return (session === undefined ? query.all() : query.all(session)).map((row) => stage(row))
  }

  activeStage(id: string): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? AND ended_at IS NULL ORDER BY rowid DESC LIMIT 1`).get(id)
    return row ? stage(row) : null
  }

  latestStage(id: string, agent: AgentKind): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE conversation_id = ? AND agent = ? ORDER BY rowid DESC LIMIT 1`).get(id, agent)
    return row ? stage(row) : null
  }

  latestChatStage(agent: AgentKind, account: string): ConversationStage | null {
    return this.recentChatStages(agent, account, 1)[0] ?? null
  }

  // Null account on an older stage means it ran on the local login.
  recentChatStages(agent: AgentKind, account: string, limit = 10): ConversationStage[] {
    return this.db.prepare(`${STAGE_SELECT} WHERE agent = ? AND provider_route IS NULL AND COALESCE(account, 'default') = ?
      ORDER BY started_at DESC, rowid DESC LIMIT ?`).all(agent, account, limit).map(stage)
  }

  savedChatCatalog(agent: AgentKind, account: string): { catalog: ChatCatalog; updatedAt: number } | null {
    const row = this.db.prepare('SELECT data, updated_at FROM agent_catalogs WHERE agent = ? AND account = ?').get(agent, account)
    if (!row || typeof row.updated_at !== 'number') return null
    const catalog = parsedJson(row.data, ChatCatalog)
    return catalog?.models.length ? { catalog, updatedAt: row.updated_at } : null
  }

  saveChatCatalog(agent: AgentKind, account: string, catalog: ChatCatalog): void {
    this.db.prepare(`INSERT INTO agent_catalogs (agent, account, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(agent, account) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
      .run(agent, account, JSON.stringify(catalog), this.now())
  }

  stage(id: string): ConversationStage | null {
    const row = this.db.prepare(`${STAGE_SELECT} WHERE id = ?`).get(id)
    return row ? stage(row) : null
  }

  startStage(conversationId: string, agent: AgentKind, providerSessionId: string | null, receivedSequence: number, id = randomUUID(), planOnly = false, route: ProviderRoute | null = null, account: string | null = null): ConversationStage {
    this.db.prepare(`INSERT INTO conversation_stages
      (id, conversation_id, agent, provider_session_id, received_sequence, started_at, plan_only, provider_route, account)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, conversationId, agent, providerSessionId, receivedSequence, this.now(), Number(planOnly), route ? JSON.stringify(route) : null, account)
    return this.stage(id)!
  }

  setStageContextReceipt(id: string, receipt: ContextReceipt): void {
    this.db.prepare('UPDATE conversation_stages SET context_receipt_json = ? WHERE id = ?')
      .run(JSON.stringify(ContextReceipt.parse(receipt)), id)
  }

  contextReceipt(conversationId: string, stageId?: string): ContextReceipt | null {
    const row = stageId === undefined
      ? this.db.prepare(`SELECT context_receipt_json FROM conversation_stages WHERE conversation_id = ?
          ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(conversationId)
      : this.db.prepare('SELECT context_receipt_json FROM conversation_stages WHERE conversation_id = ? AND id = ?').get(conversationId, stageId)
    return typeof row?.context_receipt_json === 'string' ? ContextReceipt.parse(JSON.parse(row.context_receipt_json)) : null
  }

  // How far a chat stage's output has been read, counted like the daemon's offsets.
  chatOffset(id: string): number {
    return Number(this.db.prepare('SELECT chat_offset FROM conversation_stages WHERE id = ?').get(id)?.chat_offset ?? 0)
  }

  setChatOffset(id: string, offset: number): void {
    this.db.prepare('UPDATE conversation_stages SET chat_offset = MAX(chat_offset, ?) WHERE id = ?').run(offset, id)
  }

  attachStage(id: string, sessionId: string): void {
    this.db.prepare('UPDATE conversation_stages SET session_id = ? WHERE id = ?').run(sessionId, id)
  }

  deleteStage(id: string): void {
    this.db.prepare('DELETE FROM conversation_stages WHERE id = ?').run(id)
  }

  endStage(id: string, exitCode: number | null): void {
    this.db.prepare(`UPDATE conversation_stages SET ended_at = ?, exit_code = ?,
      received_sequence = (SELECT COALESCE(MAX(sequence), 0) FROM conversation_messages WHERE conversation_id = conversation_stages.conversation_id)
      WHERE id = ? AND ended_at IS NULL`).run(this.now(), exitCode, id)
  }

  setProviderSession(id: string, providerSessionId: string): void {
    this.db.prepare('UPDATE conversation_stages SET provider_session_id = ? WHERE id = ?').run(providerSessionId, id)
    this.db.prepare(`INSERT OR IGNORE INTO conversation_native_sessions (conversation_id, agent, provider_session_id, cwd, account)
      SELECT s.conversation_id, s.agent, ?, c.workspace_path, s.account FROM conversation_stages s
      JOIN conversations c ON c.id = s.conversation_id WHERE s.id = ?`).run(providerSessionId, id)
  }

  messages(id: string, after = 0): ConversationMessage[] {
    return this.db.prepare(`${MESSAGE_SELECT} WHERE conversation_id = ? AND sequence > ? ORDER BY sequence`).all(id, after).map(message)
  }

  // The latest matching message per conversation: SQLite takes the bare text column from the
  // row holding MAX(sequence). lower() folds only ASCII, which CJK text does not need.
  // Free conversations only, as list() is.
  searchMessages(query: string): Array<{ conversationId: string; text: string }> {
    return this.db.prepare(`SELECT conversation_id AS conversationId, text, MAX(sequence) AS sequence
      FROM conversation_messages WHERE instr(lower(text), lower(?)) > 0
      AND conversation_id IN (SELECT id FROM conversations WHERE ${FREE_CONVERSATION}) GROUP BY conversation_id`)
      .all(query).map((row) => ({ conversationId: String(row.conversationId), text: String(row.text) }))
  }

  hasProviderMessages(conversationId: string, providerSessionId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM conversation_messages m JOIN conversation_stages s ON s.id = m.stage_id
      WHERE m.conversation_id = ? AND s.provider_session_id = ? LIMIT 1`).get(conversationId, providerSessionId) !== undefined
  }

  maxSequence(id: string): number {
    return Number(this.db.prepare('SELECT MAX(sequence) AS sequence FROM conversation_messages WHERE conversation_id = ?').get(id)?.sequence ?? 0)
  }

  titleProgress(id: string): { sequence: number; rounds: number } {
    const row = this.db.prepare('SELECT title_sequence, title_rounds FROM conversations WHERE id = ?').get(id)
    return { sequence: Number(row?.title_sequence ?? 0), rounds: Number(row?.title_rounds ?? 0) }
  }

  claimTitleRound(id: string, sequence: number): boolean {
    return this.db.prepare(`UPDATE conversations SET title_sequence = ?, title_rounds = title_rounds + 1
      WHERE id = ? AND title_sequence < ?`).run(sequence, id, sequence).changes > 0
  }

  // Naming in the background is not new activity and must not reorder conversations.
  setGeneratedTitle(id: string, title: string): Conversation | null {
    const result = this.db.prepare('UPDATE conversations SET title = ? WHERE id = ? AND title_locked = 0 AND archived_at IS NULL').run(title, id)
    return result.changes ? this.get(id) : null
  }

  addMessage(value: Omit<ConversationMessage, 'sequence' | 'createdAt'>): ConversationMessage | null {
    const result = this.db.prepare(`INSERT OR IGNORE INTO conversation_messages
      (conversation_id, stage_id, role, agent, text, event_key, complete, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(value.conversationId, value.stageId, value.role, value.agent, value.text, value.eventKey, Number(value.complete), this.now())
    if (result.changes === 0) return null
    const row = this.db.prepare(`${MESSAGE_SELECT} WHERE sequence = ?`).get(Number(result.lastInsertRowid))
    return row ? message(row) : null
  }

  completePendingUsers(stageId: string): void {
    this.db.prepare(`UPDATE conversation_messages SET complete = 1
      WHERE stage_id = ? AND role = 'user' AND complete = 0`).run(stageId)
  }

  deletions(): ConversationDeletionJob[] {
    return this.db.prepare('SELECT data FROM conversation_deletions ORDER BY rowid').all()
      .map((row) => ConversationDeletionJob.parse(JSON.parse(String(row.data))))
  }

  deletionFor(id: string): ConversationDeletionJob | undefined {
    return this.deletions().find((job) => !job.localRemoved && job.conversationIds.includes(id))
  }

  saveDeletion(job: ConversationDeletionJob): void {
    this.db.prepare('INSERT INTO conversation_deletions (root_id, data) VALUES (?, ?) ON CONFLICT(root_id) DO UPDATE SET data = excluded.data')
      .run(job.rootId, JSON.stringify(job))
  }

  deleteDeletion(id: string): void { this.db.prepare('DELETE FROM conversation_deletions WHERE root_id = ?').run(id) }

  // The helpers, delegates and agent-spawned Lines below one conversation. Only a Line named as the
  // origin of another Line, never a bridge's, goes with it.
  deletionTree(id: string): string[] {
    const conversations = this.list()
    const ids = new Set([id])
    let previous = 0
    while (previous !== ids.size) {
      previous = ids.size
      for (const conversation of conversations) {
        const peerParent = peerLineParentId(conversation.origin)
        if ((conversation.parentConversationId && ids.has(conversation.parentConversationId)) || (conversation.helperOf && ids.has(conversation.helperOf)) || (peerParent !== null && ids.has(peerParent))) ids.add(conversation.id)
      }
    }
    return [...ids]
  }

  rememberNativeTarget(conversationId: string, agent: z.infer<typeof AgentKind>, providerSessionId: string, cwd: string, account: string | null, home?: string, artifacts?: readonly NativeArtifact[]): string | undefined {
    const previous = this.db.prepare(`SELECT native, artifacts FROM conversation_native_sessions
      WHERE conversation_id = ? AND agent = ? AND provider_session_id = ? AND cwd = ?`).get(conversationId, agent, providerSessionId, cwd)
    const native = parsedJson(previous?.native, NativeSession)
    const scopes = mergeNativeArtifacts(artifacts, native ? nativeSessionArtifacts(native) : undefined, parsedJson(previous?.artifacts, z.array(NativeArtifact)) ?? undefined)
    const updated = native && scopes ? { ...native, artifacts: scopes } : native
    this.db.prepare(`INSERT INTO conversation_native_sessions (conversation_id, agent, provider_session_id, cwd, account, home, artifacts, native)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, agent, provider_session_id, cwd)
      DO UPDATE SET home = COALESCE(conversation_native_sessions.home, excluded.home), artifacts = excluded.artifacts,
        native = COALESCE(excluded.native, conversation_native_sessions.native)`)
      .run(conversationId, agent, providerSessionId, cwd, account, home ?? null, scopes ? JSON.stringify(scopes) : null, updated ? JSON.stringify(updated) : null)
    const saved = this.db.prepare(`SELECT home FROM conversation_native_sessions
      WHERE conversation_id = ? AND agent = ? AND provider_session_id = ? AND cwd = ?`).get(conversationId, agent, providerSessionId, cwd)
    return typeof saved?.home === 'string' ? saved.home : undefined
  }

  rememberNativeSession(conversationId: string, agent: z.infer<typeof AgentKind>, providerSessionId: string, cwd: string, account: string | null, native: NativeSession): void {
    const previous = this.db.prepare(`SELECT native, artifacts FROM conversation_native_sessions
      WHERE conversation_id = ? AND agent = ? AND provider_session_id = ? AND cwd = ?`).get(conversationId, agent, providerSessionId, cwd)
    const saved = parsedJson(previous?.native, NativeSession)
    const merged = saved ? mergeNativeSessions(saved, native) : native
    const artifacts = mergeNativeArtifacts(merged.artifacts, parsedJson(previous?.artifacts, z.array(NativeArtifact)) ?? undefined)
    const session = artifacts ? { ...merged, artifacts } : merged
    this.db.prepare(`INSERT INTO conversation_native_sessions (conversation_id, agent, provider_session_id, cwd, account, native)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(conversation_id, agent, provider_session_id, cwd)
      DO UPDATE SET native = excluded.native`)
      .run(conversationId, agent, providerSessionId, cwd, account, JSON.stringify(session))
  }

  nativeSessions(ids: readonly string[]): Array<{ agent: z.infer<typeof AgentKind>; providerSessionId: string; session: NativeSession }> {
    const selected = new Set(ids)
    return this.db.prepare('SELECT conversation_id, agent, provider_session_id, native FROM conversation_native_sessions WHERE native IS NOT NULL ORDER BY rowid').all()
      .filter((row) => selected.has(String(row.conversation_id)))
      .map((row) => ({ agent: AgentKind.parse(row.agent), providerSessionId: String(row.provider_session_id), session: NativeSession.parse(JSON.parse(String(row.native))) }))
  }

  nativeTargets(ids: readonly string[]): Array<NativeSessionTarget & { agent: z.infer<typeof AgentKind>; account: string | null }> {
    const NativeTarget = NativeSessionTarget.extend({ agent: AgentKind, account: z.string().nullable() })
    const selected = new Set(ids)
    const resolved = new Set(this.db.prepare('SELECT conversation_id, agent, provider_session_id FROM conversation_native_sessions WHERE native IS NOT NULL').all()
      .map((row) => JSON.stringify([row.conversation_id, row.agent, row.provider_session_id])))
    const found = new Map<string, z.infer<typeof NativeTarget>>()
    for (const conversation of this.list().filter((each) => selected.has(each.id))) {
      const rows = this.db.prepare(`SELECT agent, provider_session_id AS providerSessionId, cwd, account, home, artifacts
        FROM conversation_native_sessions WHERE conversation_id = ?
        UNION SELECT agent, provider_session_id AS providerSessionId, ? AS cwd, account, NULL AS home, NULL AS artifacts FROM conversation_stages
          WHERE conversation_id = ? AND provider_session_id IS NOT NULL
        UNION SELECT agent, provider_session_id AS providerSessionId, ? AS cwd, NULL AS account, NULL AS home, NULL AS artifacts FROM session_imports WHERE conversation_id = ?`)
        .all(conversation.id, conversation.workspacePath, conversation.id, conversation.workspacePath, conversation.id)
      for (const row of rows) {
        const target = NativeTarget.parse({ ...row, home: row.home ?? undefined, artifacts: parsedJson(row.artifacts, z.array(NativeArtifact)) ?? undefined })
        if (resolved.has(JSON.stringify([conversation.id, target.agent, target.providerSessionId]))) continue
        const key = JSON.stringify([target.agent, target.providerSessionId, target.cwd, target.account, target.home])
        const artifacts = mergeNativeArtifacts(target.artifacts, found.get(key)?.artifacts)
        found.set(key, artifacts ? { ...target, artifacts } : target)
      }
    }
    const captured = new Set([...found.values()].filter((target) => target.home !== undefined).map((target) => JSON.stringify([target.agent, target.providerSessionId, target.cwd])))
    return [...found.values()].filter((target) => target.home !== undefined || !captured.has(JSON.stringify([target.agent, target.providerSessionId, target.cwd])))
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
  }

  // Every agent session a stage here ran or resumed, by agent: imported ones among them.
  providerSessions(): Set<string> {
    return new Set(this.db.prepare('SELECT DISTINCT agent, provider_session_id AS id FROM conversation_stages WHERE provider_session_id IS NOT NULL')
      .all().map((row) => `${String(row.agent)}:${String(row.id)}`))
  }

  sessionImports(): SessionImport[] {
    return this.db.prepare(`SELECT agent, provider_session_id AS sessionId, conversation_id AS conversationId,
      imported_through AS importedThrough, source_modified_at AS sourceModifiedAt FROM session_imports`).all().map((row) => SessionImport.parse(row))
  }

  recordSessionImport(value: SessionImport): void {
    this.db.prepare(`INSERT INTO session_imports (agent, provider_session_id, conversation_id, imported_through, source_modified_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (agent, provider_session_id) DO UPDATE SET conversation_id = excluded.conversation_id,
      imported_through = excluded.imported_through, source_modified_at = excluded.source_modified_at`)
      .run(value.agent, value.sessionId, value.conversationId, value.importedThrough, value.sourceModifiedAt)
  }

  removeSessionImport(agent: AgentKind, sessionId: string): void {
    this.db.prepare('DELETE FROM session_imports WHERE agent = ? AND provider_session_id = ?').run(agent, sessionId)
  }

  pruneArchivedMessages(archivedBefore: number, maxChars = 4000): number {
    const rows = this.db.prepare(`
      SELECT m.sequence, m.text FROM conversation_messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.archived_at IS NOT NULL AND c.archived_at <= ?
      AND length(m.text) > ?
    `).all(archivedBefore, maxChars) as Array<{ sequence: number; text: string }>

    if (!rows.length) return 0

    const update = this.db.prepare('UPDATE conversation_messages SET text = ? WHERE sequence = ?')
    let pruned = 0
    for (const row of rows) {
      const truncated = row.text.slice(0, maxChars) + '\n\n[超期归档输出已精简]'
      update.run(truncated, row.sequence)
      pruned++
    }
    return pruned
  }

  optimizeDatabase(): void {
    try {
      this.db.exec('PRAGMA optimize')
    } catch {}
  }
}
