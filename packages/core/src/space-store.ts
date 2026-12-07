import type { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SPACE_ID, WorkbenchSpaceV2, type AgentKind, type RpcParsedParams } from '@conclave/protocol'
import type { NodeRegistry } from './node-registry'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'

export class SpaceStore {
  constructor(private readonly db: DatabaseSync, private readonly nodes: NodeRegistry) {}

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

  save(input: RpcParsedParams<'workbenchesV2.save'>) {
    const now = Date.now()
    const previous = this.db.prepare('SELECT created_at FROM workbench_spaces_v2 WHERE id=?').get(input.id)
    const space = WorkbenchSpaceV2.parse({ ...input, createdAt: previous?.created_at ?? now, updatedAt: now })
    const node = this.nodes.get(space.defaultNodeId)
    if (node.allowedSpaces && !node.allowedSpaces.includes(space.id)) throw new Rejection('node-space-forbidden')
    runInTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO workbench_spaces_v2(id,position,data_json,created_at,updated_at)
      VALUES (?,(SELECT COALESCE(MAX(position),-1)+1 FROM workbench_spaces_v2),?,?,?) ON CONFLICT(id) DO UPDATE SET
      data_json=excluded.data_json, updated_at=excluded.updated_at`)
        .run(space.id, JSON.stringify(space), space.createdAt, space.updatedAt)
    })
    return space
  }

  delete(id: string): void {
    if (id === DEFAULT_SPACE_ID) throw new Rejection('cannot-delete-default-space')
    // Do not cascade into historical workbench records when deleting an empty space.
    const tables = ['conversations', 'terminals', 'federated_routes', 'matters', 'work_runs', 'workflows', 'resources', 'triggers',
      'saved_workbench_views', 'launch_recipes', 'workspace_panes', 'workspace_room_messages', 'toolkit_bundles', 'external_apps', 'toolkit_activity',
      'toolkit_mounts', 'external_app_watch', 'external_app_outputs', 'delivery_targets', 'delivery_records', 'delivery_review_materials',
      'delivery_inbound_events', 'intake_sources']
    runInTransaction(this.db, () => {
      if (tables.some(table => this.db.prepare(`SELECT 1 FROM ${table} WHERE space_id=? LIMIT 1`).get(id))) {
        throw new Rejection('space-in-use')
      }
      if (!this.db.prepare('DELETE FROM workbench_spaces_v2 WHERE id=?').run(id).changes) throw new Rejection('record-not-found')
    })
  }
}
