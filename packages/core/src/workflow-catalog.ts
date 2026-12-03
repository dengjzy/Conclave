import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  Artifact,
  WatchedMedia,
  DEFAULT_SPACE_ID,
  type AgentKind,
  Matter,
  Resource,
  WorkbenchSpaceV2,
  WorkflowDefinition,
  WorktreeAllocation,
  type RpcParsedParams
} from '@conclave/protocol'
import { Rejection } from './rejection'
import { readArtifact, readStepRun, readWorkRun } from './run-records'
import { seedSavedWorkbenchViews } from './saved-workbench-schema'
import { runInTransaction } from './sqlite-transaction'

const RESOURCE_COLUMNS = `SELECT id,space_id AS spaceId,kind,label,node_id AS nodeId,uri_or_path AS uriOrPath,
  default_access AS defaultAccess,connector_json AS connector,metadata_json AS metadata,created_at AS createdAt,updated_at AS updatedAt FROM resources`

type CatalogTable = 'resources' | 'matters' | 'workflows' | 'triggers' | 'workbench_spaces_v2'

export class WorkflowCatalog {
  constructor(readonly db: DatabaseSync) {}

  remove(table: CatalogTable, id: string): void {
    if (table === 'workbench_spaces_v2') {
      if (id === DEFAULT_SPACE_ID) throw new Rejection('cannot-delete-default-space')
      if (
        ['matters', 'work_runs', 'workflows', 'resources', 'triggers', 'conversations', 'terminals', 'federated_routes'].some((name) =>
          this.db.prepare(`SELECT 1 FROM ${name} WHERE space_id=? LIMIT 1`).get(id)
        )
      )
        throw new Rejection('space-in-use')
    }
    if (table === 'resources') {
      const used = this.db
        .prepare(
          `SELECT 1 FROM triggers WHERE json_extract(data_json,'$.source.resourceId')=?
        UNION ALL SELECT 1 FROM matters,json_each(matters.data_json,'$.resourceIds') r WHERE r.value=?
        UNION ALL SELECT 1 FROM workbench_spaces_v2,json_each(workbench_spaces_v2.data_json,'$.resourceIds') r WHERE r.value=?
        UNION ALL SELECT 1 FROM workflows,json_tree(definition_json) r WHERE r.value=? LIMIT 1`
        )
        .get(id, id, id, id)
      if (used) throw new Rejection('resource-in-use')
    }
    if (
      table === 'workflows' &&
      this.db.prepare(`SELECT 1 FROM triggers WHERE json_extract(data_json,'$.workflowId')=?
        UNION ALL SELECT 1 FROM workbench_spaces_v2 s, json_each(s.data_json,'$.workflowIds') w WHERE w.value=? LIMIT 1`).get(id, id)
    ) {
      throw new Rejection('workflow-in-use')
    }
    if (
      table === 'matters' &&
      this.db.prepare("SELECT 1 FROM triggers WHERE json_extract(data_json,'$.matterId')=?").get(id)
    ) {
      throw new Rejection('matter-in-use')
    }
    if (!this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id).changes) throw new Rejection('record-not-found')
  }

  private timestamps(table: CatalogTable, id: string, spaceId?: string | null) {
    const old = this.db
      .prepare(`SELECT created_at${spaceId !== undefined ? ', space_id' : ''} FROM ${table} WHERE id=?`)
      .get(id)
    if (old && spaceId !== undefined && old.space_id !== spaceId) throw new Rejection('space-mismatch')
    const updatedAt = Date.now()
    return { createdAt: Number(old?.created_at ?? updatedAt), updatedAt }
  }

  requireSpace(id: string): void {
    if (!this.db.prepare('SELECT 1 FROM workbench_spaces_v2 WHERE id=?').get(id)) throw new Rejection('space-not-found')
  }

  spaces() {
    return this.db
      .prepare('SELECT data_json FROM workbench_spaces_v2 ORDER BY position,id')
      .all()
      .map((row) => WorkbenchSpaceV2.parse(JSON.parse(String(row.data_json))))
  }

  space(id: string): WorkbenchSpaceV2 {
    const row = this.db.prepare('SELECT data_json FROM workbench_spaces_v2 WHERE id=?').get(id)
    if (!row) throw new Rejection('space-not-found')
    return WorkbenchSpaceV2.parse(JSON.parse(String(row.data_json)))
  }

  defaultsFor(id?: string | null, agent?: AgentKind | null) {
    const space = this.space(id ?? DEFAULT_SPACE_ID)
    const selected = agent ?? space.defaultAgent
    return { spaceId: space.id, preferredAccount: selected ? space.agentAccounts[selected] ?? null : null,
      modelProvider: space.modelProvider, mcpServers: space.mcpServers }
  }

  saveSpace(input: RpcParsedParams<'workbenchesV2.save'>) {
    const space = WorkbenchSpaceV2.parse({ ...input, ...this.timestamps('workbench_spaces_v2', input.id) })
    this.checkResources(space.id, space.resourceIds)
    for (const node of new Set([space.defaultNodeId, ...space.mcpNodeIds])) this.checkNode(node, space.id)
    for (const id of space.workflowIds) {
      const workflow = this.workflow(id)
      if (workflow.spaceId !== null && workflow.spaceId !== space.id) throw new Rejection('workflow-space-mismatch')
    }
    runInTransaction(this.db, () => {
      const existing = this.db.prepare('SELECT 1 FROM workbench_spaces_v2 WHERE id=?').get(space.id)
      this.db.prepare(`INSERT INTO workbench_spaces_v2(id,position,data_json,created_at,updated_at)
      VALUES (?,(SELECT COALESCE(MAX(position),-1)+1 FROM workbench_spaces_v2),?,?,?) ON CONFLICT(id) DO UPDATE SET
      data_json=excluded.data_json, updated_at=excluded.updated_at`)
        .run(space.id, JSON.stringify(space), space.createdAt, space.updatedAt)
      if (!existing) seedSavedWorkbenchViews(this.db, space)
    })
    return space
  }

  private checkResources(spaceId: string, ids: readonly string[]): void {
    for (const id of ids) {
      const resource = this.resource(id)
      if (resource.spaceId !== null && resource.spaceId !== spaceId) throw new Rejection('resource-space-mismatch')
    }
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

  checkNode(nodeId: string, spaceId: string | null) {
    const node = this.db.prepare('SELECT allowed_spaces_json FROM nodes WHERE id=?').get(nodeId)
    if (!node) throw new Rejection('node-not-found')
    const allowed: unknown = JSON.parse(String(node.allowed_spaces_json))
    if (Array.isArray(allowed) && !allowed.includes(spaceId)) throw new Rejection('node-space-mismatch')
  }

  saveResource(input: RpcParsedParams<'resources.save'>) {
    const id = input.id ?? randomUUID()
    if (input.spaceId !== null) this.requireSpace(input.spaceId)
    this.checkNode(input.nodeId, input.spaceId)
    if (
      (input.nodeId !== 'local' || !path.isAbsolute(input.uriOrPath)) &&
      this.db.prepare("SELECT 1 FROM triggers WHERE json_extract(data_json,'$.source.resourceId')=?").get(id)
    ) {
      throw new Rejection('watcher-requires-local-resource')
    }
    const r = Resource.parse({ ...input, id, ...this.timestamps('resources', id, input.spaceId) })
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
    return runInTransaction(this.db, () => {
      this.requireSpace(input.spaceId)
      this.checkResources(input.spaceId, input.resourceIds)
      const id = input.id ?? randomUUID()
      const existing = this.db.prepare('SELECT space_id,data_json,created_at,updated_at FROM matters WHERE id=?').get(id)
      if (existing && existing.space_id !== input.spaceId) throw new Rejection('space-mismatch')
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== existing?.updated_at) {
        throw new Rejection('matter-revision-conflict', 'This matter changed. Reload it before applying your edits.')
      }
      const previous = existing ? Matter.parse(JSON.parse(String(existing.data_json))) : null
      const updatedAt = Math.max(Date.now(), Number(existing?.updated_at ?? -1) + 1)
      const matter = Matter.parse({
        ...input, id, updatedAt, createdAt: Number(existing?.created_at ?? updatedAt),
        tags: input.tags ?? previous?.tags,
        media: input.media ?? previous?.media,
        publications: input.publications ?? previous?.publications
      })
      this.db.prepare(`INSERT INTO matters(id,space_id,kind,title,body,stage,triage,data_json,archived_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,
        stage=excluded.stage,triage=excluded.triage,data_json=excluded.data_json,archived_at=excluded.archived_at,
        updated_at=excluded.updated_at`)
        .run(id, matter.spaceId, matter.kind, matter.title, matter.body, matter.stage, Number(matter.triage),
          JSON.stringify(matter), matter.archivedAt, matter.createdAt, matter.updatedAt)
      return matter
    })
  }

  workflows(spaceId: string) {
    return this.db
      .prepare('SELECT definition_json FROM workflows WHERE space_id=? OR space_id IS NULL ORDER BY name,id')
      .all(spaceId)
      .map((row) => WorkflowDefinition.parse(JSON.parse(String(row.definition_json))))
  }

  workflow(id: string) {
    const row = this.db.prepare('SELECT definition_json FROM workflows WHERE id=?').get(id)
    if (!row) throw new Rejection('workflow-not-found')
    return WorkflowDefinition.parse(JSON.parse(String(row.definition_json)))
  }

  saveWorkflow(input: WorkflowDefinition) {
    if (input.spaceId !== null) this.requireSpace(input.spaceId)
    const { createdAt, updatedAt } = this.timestamps('workflows', input.id, input.spaceId)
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

  artifact(id: string): Artifact {
    const row = this.db.prepare('SELECT space_id,spec FROM external_app_outputs WHERE id=?').get(id)
    if (!row) return readArtifact(this.db, id)
    const output = WatchedMedia.parse(JSON.parse(String(row.spec)))
    return Artifact.parse({
      id, spaceId: row.space_id, matterId: output.matterId, workspaceTabId: output.tabId, nodeId: output.nodeId,
      revision: output.revision, kind: output.kind, title: (output.relativePath.split('/').at(-1) ?? 'media').slice(0, 200),
      uriOrPath: output.relativePath, digest: output.digest, createdAt: output.createdAt,
      metadata: { appId: output.appId, resourceId: output.resourceId, relativePath: output.relativePath, tabId: output.tabId, byteSize: output.size }
    })
  }

  artifacts({ spaceId, matterId, runId, stepRunId, tabId }: RpcParsedParams<'artifacts.list'>) {
    if (tabId) {
      if (runId || stepRunId) return []
      return this.db.prepare('SELECT id FROM external_app_outputs WHERE space_id=? AND tab_id=? AND (? IS NULL OR matter_id=?) ORDER BY rowid')
        .all(spaceId, tabId, matterId ?? null, matterId ?? null).map(row => this.artifact(String(row.id)))
    }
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

  worktrees(runId: string) {
    return this.db
      .prepare(
        `SELECT id,run_id AS runId,step_run_id AS stepRunId,space_id AS spaceId,
      resource_id AS resourceId,node_id AS nodeId,worktree_path AS worktreePath,branch,base_commit AS baseCommit,
      created_at AS createdAt FROM worktree_allocations WHERE run_id=? ORDER BY created_at,id`
      )
      .all(runId)
      .map((row) => WorktreeAllocation.parse(row))
  }
}
