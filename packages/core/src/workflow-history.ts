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

function migrateSpace(db: DatabaseSync, raw: unknown, position: number): void {
  const legacy = WorkbenchSpaceV2.parse(raw)
  const resources = legacy.projectPaths.map((uri) =>
    importGitRepo(db, legacy.id, uri, legacy.createdAt, legacy.updatedAt)
  )
  const space = { ...legacy, resourceIds: [...new Set([...legacy.resourceIds, ...resources])] }
  db.prepare(
    `INSERT INTO workbench_spaces_v2(id,position,data_json,created_at,updated_at)
    VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING`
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
  metadata: Record<string, unknown>
): void {
  const requestId = `history:${kind}:${sourceId}`
  const workflowSnapshot = WorkflowDefinition.parse({
    id: `history:${kind}`,
    name: kind === 'conversation' ? '会话记录' : '已复核转写',
    steps: [{ key: kind, title: kind === 'conversation' ? '会话' : '转写', kind: 'agent', agent: {} }]
  })
  const run = WorkRun.parse({
    id: historyId('run', requestId),
    requestId,
    matterId: matter.id,
    spaceId: matter.spaceId,
    workflowId: workflowSnapshot.id,
    workflowSnapshot,
    status: 'succeeded',
    currentStepKey: kind,
    createdAt: startedAt,
    updatedAt: endedAt
  })
  const stepId = historyId('step', requestId)
  db.prepare(
    `INSERT INTO work_runs(id,space_id,matter_id,workflow_id,request_id,status,current_step_key,data_json,created_at,updated_at)
    VALUES (?,?,?,?,?,'succeeded',?,?,?,?) ON CONFLICT(id) DO NOTHING`
  ).run(run.id, run.spaceId, matter.id, run.workflowId, requestId, kind, JSON.stringify(run), startedAt, endedAt)
  const conversationId = kind === 'conversation' && z.uuid().safeParse(sourceId).success ? sourceId : null
  db.prepare(
    `INSERT INTO step_runs(id,run_id,space_id,step_key,attempt,status,host_node_id,conversation_id,started_at,ended_at)
    VALUES (?,?,?,?,1,'succeeded','local',?,?,?) ON CONFLICT(id) DO NOTHING`
  ).run(stepId, run.id, matter.spaceId, kind, conversationId, startedAt, endedAt)
  const text = JSON.stringify(metadata)
  db.prepare(
    `INSERT INTO artifacts(id,space_id,matter_id,run_id,step_run_id,output_name,kind,title,uri_or_path,digest,metadata_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`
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
    for (const row of db.prepare('SELECT * FROM workbench_spaces ORDER BY position').iterate()) {
      const fallback = WorkbenchSpaceV2.parse({
        id: row.id,
        name: String(row.id).slice(0, 60),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })
      migrateSpace(db, jsonField(WorkbenchSpaceV2, row.data, fallback), Number(row.position))
    }
    // WorkbenchStore seeds the legacy default after migrations on a fresh database.
    if (!db.prepare('SELECT 1 FROM workbench_spaces_v2 WHERE id=?').get(DEFAULT_SPACE_ID)) {
      migrateSpace(db, { id: DEFAULT_SPACE_ID, name: '通用工作台', icon: 'layers', createdAt: 0, updatedAt: 0 }, 0)
    }
    const conversations = db.prepare(
      'SELECT id,title,created_at,updated_at FROM conversations WHERE task_id=? ORDER BY created_at,id'
    )
    const transcripts = db.prepare(`SELECT id,segments,created_at,reviewed_at FROM capability_runs
      WHERE task_id=? AND reviewed_at IS NOT NULL AND status='succeeded' ORDER BY created_at,id`)
    const repos = db.prepare('SELECT path FROM task_repos WHERE task_id=? ORDER BY position')
    for (const row of db.prepare('SELECT * FROM tasks ORDER BY created_at,id').iterate()) {
      const oldId = String(row.id)
      const spaceId = String(row.space_id || DEFAULT_SPACE_ID)
      const source = jsonField(TaskSource.nullable(), row.source, null)
      const snapshot = jsonField(SourceSnapshot.nullable(), row.source_snapshot, null)
      const images = jsonField(z.array(TaskImage), row.images, [])
      const resourceIds = repos
        .all(oldId)
        .map(({ path }) => importGitRepo(db, spaceId, String(path), Number(row.created_at), Number(row.updated_at)))
      const matter = Matter.parse({
        id: z.uuid().safeParse(oldId).success ? oldId : historyId('matter', oldId),
        spaceId,
        resourceIds,
        title: (String(row.title).trim() || oldId).slice(0, 200),
        body: String(row.details).slice(0, 100_000),
        stage: row.status,
        triage: Boolean(row.triage),
        customFields: jsonField(Matter.shape.customFields, row.custom_fields, {}),
        externalRef: source && {
          connectorId: source.provider + '/' + source.instance,
          externalKey: source.key,
          url: source.url,
          snapshotMarkdown: snapshot?.markdown ?? null,
          fetchedAt: snapshot?.fetchedAt ?? row.updated_at
        },
        attachments: [
          ...images.map((image) => ({ image, untrusted: false })),
          ...(snapshot?.images ?? []).map((image) => ({ image, untrusted: true }))
        ].map(({ image, untrusted }) => ({
          id: image.id,
          name: image.name,
          kind: 'image',
          pathOrDigest: image.id,
          byteSize: 0,
          untrusted
        })),
        archivedAt: row.archived_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })
      db.prepare(
        `INSERT INTO matters(id,space_id,title,body,stage,triage,data_json,archived_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`
      ).run(
        matter.id,
        spaceId,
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
          { conversationId: c.id }
        )
      }
      for (const c of transcripts.all(oldId)) {
        const segments = z.array(TranscriptSegment).parse(JSON.parse(String(c.segments)))
        recordHistory(
          db,
          matter,
          String(c.id),
          'transcript',
          matter.title,
          Number(c.created_at),
          Number(c.reviewed_at),
          { segments, reviewedAt: c.reviewed_at, capabilityRunId: c.id }
        )
      }
    }
  })
}
