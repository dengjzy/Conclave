import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  DEFAULT_SPACE_ID,
  Matter,
  SourceSnapshot,
  TaskImage,
  TaskSource,
  TranscriptSegment,
  WorkbenchSpaceV2,
  WORKBENCH_PRESETS,
  WorkflowDefinition,
  WorkRun
} from '@conclave/protocol'
import { runInTransaction } from './sqlite-transaction'

// Old test/dev databases also contain pre-UUID task IDs. Namespaced IDs make replay deterministic.
function historyId(table: string, key: string): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([table, key]))
    .digest('hex')
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32)
  ].join('-')
}

function jsonField<T>(schema: z.ZodType<T>, raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback
  try {
    return schema.parse(JSON.parse(raw))
  } catch {
    return fallback
  }
}

function importGitRepo(db: DatabaseSync, spaceId: string, uri: string, createdAt: number, updatedAt: number): string {
  const id = historyId('git_repo', JSON.stringify([spaceId, uri]))
  db.prepare(
    `INSERT INTO resources(id,space_id,kind,label,uri_or_path,default_access,created_at,updated_at)
    VALUES (?,?,'git_repo',?,?,'worktree',?,?) ON CONFLICT(id) DO NOTHING`
  ).run(id, spaceId, (uri.split(/[\\/]/).filter(Boolean).pop() || uri).slice(0, 120), uri, createdAt, updatedAt)
  return id
}

function mergeRepoIds(db: DatabaseSync, spaceId: string, existing: string[], imported: string[]): string[] {
  const lookup = db.prepare('SELECT uri_or_path FROM resources WHERE id=?')
  const configured = existing.filter((id) => {
    const resource = lookup.get(id)
    return !resource || historyId('git_repo', JSON.stringify([spaceId, resource.uri_or_path])) !== id
  })
  return [...new Set([...configured, ...imported])]
}

function migrateSpace(db: DatabaseSync, legacy: WorkbenchSpaceV2, position: number): void {
  const resources = legacy.projectPaths.map((uri) =>
    importGitRepo(db, legacy.id, uri, legacy.createdAt, legacy.updatedAt)
  )
  const row = db.prepare('SELECT data_json FROM workbench_spaces_v2 WHERE id=?').get(legacy.id)
  const current = row && WorkbenchSpaceV2.parse(JSON.parse(String(row.data_json)))
  const saved = current && current.updatedAt >= legacy.updatedAt ? current : legacy
  const stages = current?.stages.length ? current.stages : legacy.stages.length ? legacy.stages : WORKBENCH_PRESETS[0]!.stages
  const space = {
    ...saved, stages,
    fields: current?.fields ?? legacy.fields,
    defaultNodeId: current?.defaultNodeId ?? legacy.defaultNodeId,
    mcpNodeIds: current?.mcpNodeIds ?? legacy.mcpNodeIds,
    workflowIds: current?.workflowIds ?? legacy.workflowIds,
    resourceIds: saved === current ? current.resourceIds : mergeRepoIds(db, legacy.id, current?.resourceIds ?? [], resources)
  }
  db.prepare(
    `INSERT INTO workbench_spaces_v2(id,position,data_json,created_at,updated_at)
    VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position,
    data_json=excluded.data_json,updated_at=excluded.updated_at`
  ).run(space.id, position, JSON.stringify(space), space.createdAt, space.updatedAt)
}

function recordHistory(
  db: DatabaseSync,
  matter: Matter,
  sourceId: string,
  kind: 'conversation' | 'transcript',
  title: string,
  startedAt: number,
  endedAt: number,
  metadata: Record<string, unknown>,
  status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded',
  movedFromActiveSpace = false
): void {
  const source = movedFromActiveSpace ? JSON.stringify([matter.spaceId, sourceId]) : sourceId
  const requestId = `history:${kind}:${source}`
  const workflowSnapshot = WorkflowDefinition.parse({
    id: `history:${kind}`,
    name: kind === 'conversation' ? '会话记录' : '转写记录',
    steps: [{ key: kind, title: kind === 'conversation' ? '会话' : '转写', kind: 'agent', agent: {} }]
  })
  const run = WorkRun.parse({
    id: historyId('run', requestId),
    requestId,
    matterId: matter.id,
    spaceId: matter.spaceId,
    workflowId: workflowSnapshot.id,
    workflowSnapshot,
    status,
    currentStepKey: kind,
    createdAt: startedAt,
    updatedAt: endedAt
  })
  const stepId = historyId('step', requestId)
  db.prepare(
    `INSERT INTO work_runs(id,space_id,matter_id,workflow_id,request_id,status,current_step_key,data_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,
    matter_id=excluded.matter_id, status=excluded.status, data_json=excluded.data_json, updated_at=excluded.updated_at`
  ).run(run.id, run.spaceId, matter.id, run.workflowId, requestId, status, kind, JSON.stringify(run), startedAt, endedAt)
  const conversationId = kind === 'conversation' && z.uuid().safeParse(sourceId).success ? sourceId : null
  db.prepare(
    `INSERT INTO step_runs(id,run_id,space_id,step_key,attempt,status,host_node_id,conversation_id,started_at,ended_at)
    VALUES (?,?,?,?,1,?,'local',?,?,?) ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,
    status=excluded.status, conversation_id=excluded.conversation_id, ended_at=excluded.ended_at`
  ).run(stepId, run.id, matter.spaceId, kind, status, conversationId, startedAt, endedAt)
  const text = JSON.stringify(metadata)
  db.prepare(
    `INSERT INTO artifacts(id,space_id,matter_id,run_id,step_run_id,output_name,kind,title,uri_or_path,digest,metadata_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,
    matter_id=excluded.matter_id,title=excluded.title,digest=excluded.digest,metadata_json=excluded.metadata_json,created_at=excluded.created_at`
  ).run(
    historyId('artifact', requestId),
    matter.spaceId,
    matter.id,
    run.id,
    stepId,
    kind,
    kind === 'conversation' ? 'json' : 'transcript',
    title.slice(0, 200),
    `conclave://${kind}/${encodeURIComponent(sourceId)}`,
    createHash('sha256').update(text).digest('hex'),
    text,
    endedAt
  )
}

export function backfillWorkflowHistory(db: DatabaseSync): void {
  runInTransaction(db, () => {
    const source = (name: 'workbench_spaces' | 'tasks' | 'task_repos' | 'capability_runs') => {
      const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
      if (exists.get(name)) return name
      const legacy = '_legacy_' + name
      return exists.get(legacy) ? legacy : null
    }
    const spaceTable = source('workbench_spaces')
    const spaces = spaceTable ? db.prepare(`SELECT * FROM ${spaceTable} ORDER BY position`).iterate() : []
    for (const row of spaces) {
      const fallback = WorkbenchSpaceV2.parse({
        id: row.id,
        name: String(row.id).slice(0, 60),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })
      const parsed = jsonField(WorkbenchSpaceV2, row.data, fallback)
      migrateSpace(db, { ...parsed, id: fallback.id, createdAt: fallback.createdAt, updatedAt: fallback.updatedAt }, Number(row.position))
    }

    if (!db.prepare('SELECT 1 FROM workbench_spaces_v2 WHERE id=?').get(DEFAULT_SPACE_ID)) {
      migrateSpace(db, WorkbenchSpaceV2.parse({ id: DEFAULT_SPACE_ID, name: '通用工作台', icon: 'layers', createdAt: 0, updatedAt: 0 }), 0)
    }
    // Moving a v1 task updates its composite matter/run/step/artifact keys together.
    db.exec('PRAGMA defer_foreign_keys = ON')
    const conversations = db.prepare(
      'SELECT id,title,created_at,updated_at FROM conversations WHERE task_id=? ORDER BY created_at,id'
    )
    const capabilities = source('capability_runs')
    const transcripts = capabilities ? db.prepare(`SELECT id,segments,created_at,reviewed_at,status,error,node_id,action_id FROM ${capabilities}
      WHERE task_id=? ORDER BY created_at,id`) : null
    const repoTable = source('task_repos')
    const repos = repoTable ? db.prepare(`SELECT path FROM ${repoTable} WHERE task_id=? ORDER BY position`) : null
    const taskTable = source('tasks')
    // Some older installs removed a task while retaining its linked conversations.
    const legacyTasks = taskTable ? `SELECT id,space_id,title,details,status,triage,source,source_snapshot,images,custom_fields,archived_at,created_at,updated_at
      FROM ${taskTable} UNION ALL` : ''
    const orphan = taskTable ? `AND NOT EXISTS (SELECT 1 FROM ${taskTable} t WHERE t.id=c.task_id)` : ''
    const tasks = db.prepare(`${legacyTasks}
      SELECT c.task_id id, c.space_id, c.title, '' details, 'done' status, 0 triage, NULL source,
        NULL source_snapshot, NULL images, NULL custom_fields, NULL archived_at, c.created_at, c.created_at updated_at
      FROM conversations c WHERE c.task_id IS NOT NULL ${orphan}
      AND c.id=(SELECT h.id FROM conversations h WHERE h.task_id=c.task_id ORDER BY h.created_at,h.id LIMIT 1)
      ORDER BY created_at,id`)
    for (const row of tasks.iterate()) {
      const oldId = String(row.id)
      const spaceId = String(row.space_id || DEFAULT_SPACE_ID)
      const source = jsonField(TaskSource.nullable(), row.source, null)
      const snapshot = jsonField(SourceSnapshot.nullable(), row.source_snapshot, null)
      const images = jsonField(z.array(TaskImage), row.images, [])
      const resourceIds = (repos?.all(oldId) ?? [])
        .map(({ path }) => importGitRepo(db, spaceId, String(path), Number(row.created_at), Number(row.updated_at)))
      const priorId = z.uuid().safeParse(oldId).success ? oldId : historyId('matter', oldId)
      const previous = db.prepare('SELECT data_json FROM matters WHERE id=?').get(priorId)
      const current = previous && Matter.parse(JSON.parse(String(previous.data_json)))
      const moved = current !== undefined && current.spaceId !== spaceId
      // A v1 move cannot take a newer v2 edit or its independent bindings into another space.
      const split = moved && (current.updatedAt > Number(row.updated_at) || Boolean(db.prepare(`SELECT 1 FROM work_runs WHERE matter_id=? AND request_id NOT LIKE 'history:%'
        UNION ALL SELECT 1 FROM artifacts WHERE matter_id=? AND run_id IS NULL
        UNION ALL SELECT 1 FROM triggers WHERE json_extract(data_json,'$.matterId')=?
        UNION ALL SELECT 1 FROM peer_message_artifacts p JOIN artifacts a ON a.id=p.artifact_id WHERE a.matter_id=? LIMIT 1`)
        .get(priorId, priorId, priorId, priorId)))
      if (moved && !split) {
        // Archived chats may have disappeared from v1 after the first import.
        db.prepare('UPDATE artifacts SET space_id=? WHERE matter_id=?').run(spaceId, priorId)
        db.prepare('UPDATE step_runs SET space_id=? WHERE run_id IN (SELECT id FROM work_runs WHERE matter_id=?)').run(spaceId, priorId)
        db.prepare("UPDATE work_runs SET space_id=?, data_json=json_set(data_json,'$.spaceId',?) WHERE matter_id=?").run(spaceId, spaceId, priorId)
      }
      const imagesFromTask = [
        ...images.map((image) => ({ image, untrusted: false })),
        ...(snapshot?.images ?? []).map((image) => ({ image, untrusted: true }))
      ].map(({ image, untrusted }) => ({
        id: image.id, name: image.name, kind: 'image', pathOrDigest: image.id, byteSize: 0, untrusted
      }))
      const retained = split ? undefined : current
      const matter = Matter.parse({
        id: split ? historyId('moved-matter', JSON.stringify([spaceId, oldId])) : priorId,
        kind: retained?.kind,
        spaceId,
        resourceIds: mergeRepoIds(db, spaceId, moved ? [] : current?.resourceIds ?? [], resourceIds),
        title: (String(row.title).trim() || oldId).slice(0, 200),
        body: String(row.details).slice(0, 100_000),
        stage: row.status,
        triage: Boolean(row.triage),
        // The v18 task editor saves the whole record, omitting keys the user cleared.
        customFields: jsonField(Matter.shape.customFields, row.custom_fields, {}),
        externalRef: source && {
          connectorId: source.provider + '/' + source.instance,
          externalKey: source.key,
          url: source.url,
          snapshotMarkdown: snapshot?.markdown ?? null,
          fetchedAt: snapshot?.fetchedAt ?? row.updated_at
        },
        attachments: [
          ...(retained?.attachments.filter(a => a.kind !== 'image' || a.id !== a.pathOrDigest || a.byteSize > 0) ?? []),
          ...imagesFromTask
        ],
        tags: retained?.tags,
        media: retained?.media,
        publications: retained?.publications,
        archivedAt: row.archived_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })
      db.prepare(
        `INSERT INTO matters(id,space_id,kind,title,body,stage,triage,data_json,archived_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,
        kind=excluded.kind,title=excluded.title,body=excluded.body,stage=excluded.stage,triage=excluded.triage,data_json=excluded.data_json,
        archived_at=excluded.archived_at,updated_at=excluded.updated_at WHERE excluded.updated_at > matters.updated_at OR excluded.space_id<>matters.space_id`
      ).run(
        matter.id,
        spaceId,
        matter.kind,
        matter.title,
        matter.body,
        matter.stage,
        Number(matter.triage),
        JSON.stringify(matter),
        matter.archivedAt,
        matter.createdAt,
        matter.updatedAt
      )
      for (const c of conversations.all(oldId)) {
        recordHistory(
          db,
          matter,
          String(c.id),
          'conversation',
          String(c.title),
          Number(c.created_at),
          Number(c.updated_at),
          { conversationId: c.id },
          'succeeded',
          split
        )
      }
      for (const c of transcripts?.all(oldId) ?? []) {
        const segments = jsonField(z.array(TranscriptSegment), c.segments, [])
        recordHistory(
          db,
          matter,
          String(c.id),
          'transcript',
          matter.title,
          Number(c.created_at),
          Number(c.reviewed_at ?? c.created_at),
          { segments, reviewedAt: c.reviewed_at, capabilityRunId: c.id, status: c.status,
            actionId: c.action_id, nodeId: c.node_id, error: c.error },
          c.status === 'succeeded' ? 'succeeded' : c.status === 'failed' ? 'failed' : 'cancelled',
          split
        )
      }
    }
  })
}

const retiredTables = [
  'tasks', 'task_repos', 'task_dependencies', 'task_contracts', 'flows', 'routines',
  'capability_runs', 'workbench_spaces', 'discussions', 'discussion_members', 'discussion_posts',
  'bookmarks', 'ideas', 'squads', 'squad_runs', 'squad_work', 'agent_profiles', 'agent_calls', 'todos'
] as const

export function archiveLegacyTables(db: DatabaseSync): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  for (const name of retiredTables) {
    if (exists.get(name) && !exists.get('_legacy_' + name)) {
      db.exec(`ALTER TABLE ${name} RENAME TO _legacy_${name}`)
    }
  }
}
