import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Matter, Resource, WorkflowDefinition, type RpcParsedParams } from '@conclave/protocol'
import { Rejection } from '../src/rejection'
import { NodeRegistry } from '../src/node-registry'
import { SpaceStore } from '../src/space-store'
import { readArtifact, readStepRun, readWorkRun } from './historical-run-rows'

const RESOURCE_COLUMNS = `SELECT id,space_id AS spaceId,kind,label,node_id AS nodeId,uri_or_path AS uriOrPath,
  default_access AS defaultAccess,connector_json AS connector,metadata_json AS metadata,created_at AS createdAt,updated_at AS updatedAt FROM resources`

export class HistoricalWorkbenchRows {
  readonly spacesStore: SpaceStore
  constructor(readonly db: DatabaseSync) {
    this.spacesStore = new SpaceStore(db, new NodeRegistry(db))
  }

  spaces() { return this.spacesStore.spaces() }
  defaultsFor(id: string) { return this.spacesStore.defaultsFor(id) }
  saveSpace(input: RpcParsedParams<'workbenchesV2.save'>) { return this.spacesStore.save(input) }

  #timestamps(table: 'resources' | 'workflows', id: string) {
    const old = this.db.prepare(`SELECT created_at FROM ${table} WHERE id=?`).get(id)
    const updatedAt = Date.now()
    return { createdAt: Number(old?.created_at ?? updatedAt), updatedAt }
  }

  resources(space: string) {
    return this.db
      .prepare('SELECT id FROM resources WHERE space_id IS NULL OR space_id=? ORDER BY label,id')
      .all(space)
      .map(({ id }) => this.resource(String(id)))
  }

  resource(id: string) {
    const row = this.db.prepare(RESOURCE_COLUMNS + ' WHERE id=?').get(id)
    if (!row) throw new Rejection('resource-not-found')
    return Resource.parse({
      ...row,
      connector: JSON.parse(String(row.connector)),
      metadata: JSON.parse(String(row.metadata))
    })
  }

  saveResource(input: RpcParsedParams<'resources.save'>) {
    const id = input.id ?? randomUUID()
    const r = Resource.parse({ ...input, id, ...this.#timestamps('resources', id) })
    this.db
      .prepare(
        `INSERT INTO resources(id,space_id,kind,label,node_id,uri_or_path,default_access,connector_json,metadata_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,label=excluded.label,node_id=excluded.node_id,
      uri_or_path=excluded.uri_or_path,default_access=excluded.default_access,connector_json=excluded.connector_json,
      metadata_json=excluded.metadata_json,updated_at=excluded.updated_at`
      )
      .run(
        id,
        r.spaceId,
        r.kind,
        r.label,
        r.nodeId,
        r.uriOrPath,
        r.defaultAccess,
        JSON.stringify(r.connector),
        JSON.stringify(r.metadata),
        r.createdAt,
        r.updatedAt
      )
    return r
  }

  matters(spaceId: string) {
    return this.db
      .prepare('SELECT data_json FROM matters WHERE space_id=? ORDER BY created_at DESC,id')
      .all(spaceId)
      .map((row) => Matter.parse(JSON.parse(String(row.data_json))))
  }

  matter(id: string) {
    const row = this.db.prepare('SELECT data_json FROM matters WHERE id=?').get(id)
    if (!row) throw new Rejection('matter-not-found')
    return Matter.parse(JSON.parse(String(row.data_json)))
  }

  saveMatter(input: RpcParsedParams<'matters.save'>) {
    const id = input.id ?? randomUUID()
    const existing = this.db.prepare('SELECT created_at,updated_at FROM matters WHERE id=?').get(id)
    const updatedAt = Math.max(Date.now(), Number(existing?.updated_at ?? -1) + 1)
    const matter = Matter.parse({ ...input, id, updatedAt, createdAt: Number(existing?.created_at ?? updatedAt) })
      this.db.prepare(`INSERT INTO matters(id,space_id,kind,title,body,stage,triage,data_json,archived_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,
        stage=excluded.stage,triage=excluded.triage,data_json=excluded.data_json,archived_at=excluded.archived_at,
        updated_at=excluded.updated_at`)
        .run(id, matter.spaceId, matter.kind, matter.title, matter.body, matter.stage, Number(matter.triage),
          JSON.stringify(matter), matter.archivedAt, matter.createdAt, matter.updatedAt)
    return matter
  }

  saveWorkflow(input: WorkflowDefinition) {
    const { createdAt, updatedAt } = this.#timestamps('workflows', input.id)
    const workflow = WorkflowDefinition.parse({ ...input, updatedAt })
    this.db
      .prepare(
        `INSERT INTO workflows(id,space_id,name,definition_json,created_at,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,definition_json=excluded.definition_json,updated_at=excluded.updated_at`
      )
      .run(input.id, input.spaceId, input.name, JSON.stringify(workflow), createdAt, updatedAt)
    return workflow
  }

  runs({ spaceId, matterId }: RpcParsedParams<'runs.list'>) {
    return this.db
      .prepare('SELECT id FROM work_runs WHERE space_id=? AND (? IS NULL OR matter_id=?) ORDER BY created_at DESC,id')
      .all(spaceId, matterId ?? null, matterId ?? null)
      .map(({ id }) => readWorkRun(this.db, String(id)))
  }

  steps(runId: string) {
    return this.db
      .prepare('SELECT id FROM step_runs WHERE run_id=? ORDER BY rowid')
      .all(runId)
      .map(({ id }) => readStepRun(this.db, String(id)))
  }

  artifacts({ spaceId, matterId, runId, stepRunId }: RpcParsedParams<'artifacts.list'>) {
    return this.db
      .prepare(
        `SELECT id FROM artifacts WHERE space_id=? AND (? IS NULL OR matter_id=?)
      AND (? IS NULL OR run_id=?) AND (? IS NULL OR step_run_id=?) ORDER BY created_at,id`
      )
      .all(
        spaceId,
        matterId ?? null,
        matterId ?? null,
        runId ?? null,
        runId ?? null,
        stepRunId ?? null,
        stepRunId ?? null
      )
      .map(({ id }) => readArtifact(this.db, String(id)))
  }
}
