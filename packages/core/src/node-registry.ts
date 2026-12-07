import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { Node, WorkerIdentity } from '@conclave/protocol'
import { commandBytes, headers, nodeUrl } from './node-transport'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'

type Row = Record<string, SQLOutputValue>
const json = (value: SQLOutputValue | undefined) => (value == null ? null : JSON.parse(String(value)))

export function unpackNode(row: Row) {
  return Node.parse({
    id: row.id,
    label: row.label,
    transport: json(row.transport_json),
    leaseMode: row.lease_mode,
    maxConcurrency: row.max_concurrency,
    supportsAgentHost: Boolean(row.supports_agent_host),
    allowedSpaces: json(row.allowed_spaces_json),
    sharedMountRoot: row.shared_mount_root,
    capabilities: json(row.capabilities_json),
    mcpServices: json(row.mcp_services_json),
    idleProbe: json(row.idle_probe_json),
    status: row.status,
    lastSeenAt: row.last_seen_at
  })
}
export class NodeRegistry {
  constructor(private readonly db: DatabaseSync, private readonly credential?: (key: string) => string | undefined) {
    if (!db.prepare("SELECT id FROM nodes WHERE id='local'").get()) {
      this.save(
        Node.parse({
          id: 'local',
          label: 'Local',
          transport: { kind: 'local' },
          supportsAgentHost: true,
          status: 'online'
        })
      )
    }
  }

  list() {
    return this.db.prepare('SELECT * FROM nodes ORDER BY id').all().map(unpackNode)
  }
  get(id: string) {
    const row = this.db.prepare('SELECT * FROM nodes WHERE id=?').get(id)
    if (!row) throw new Rejection('node-not-found')
    return unpackNode(row)
  }

  save(input: Node): Node {
    const node = Node.parse(input)
    return runInTransaction(this.db, () => {
      if (node.id === 'local' && node.transport.kind !== 'local') throw new Rejection('invalid-local-node')
      if (this.held(node.id)) {
        const current = this.get(node.id)
        if (JSON.stringify(current) !== JSON.stringify(node)) throw new Rejection('node-has-lease')
        return current
      }
      const now = Date.now()
      this.db
        .prepare(
          `INSERT INTO nodes (id,label,transport_json,lease_mode,max_concurrency,supports_agent_host,
        allowed_spaces_json,shared_mount_root,capabilities_json,mcp_services_json,idle_probe_json,status,last_seen_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET label=excluded.label,transport_json=excluded.transport_json,
        lease_mode=excluded.lease_mode,max_concurrency=excluded.max_concurrency,supports_agent_host=excluded.supports_agent_host,
        allowed_spaces_json=excluded.allowed_spaces_json,shared_mount_root=excluded.shared_mount_root,capabilities_json=excluded.capabilities_json,
        mcp_services_json=excluded.mcp_services_json,idle_probe_json=excluded.idle_probe_json,status=excluded.status,last_seen_at=excluded.last_seen_at,
        updated_at=excluded.updated_at`
        )
        .run(
          node.id,
          node.label,
          JSON.stringify(node.transport),
          node.leaseMode,
          node.maxConcurrency,
          Number(node.supportsAgentHost),
          JSON.stringify(node.allowedSpaces),
          node.sharedMountRoot,
          JSON.stringify(node.capabilities),
          JSON.stringify(node.mcpServices),
          JSON.stringify(node.idleProbe),
          node.status,
          node.lastSeenAt,
          now,
          now
        )
      return node
    })
  }

  delete(id: string) {
    runInTransaction(this.db, () => {
      if (this.held(id)) throw new Rejection('node-has-lease')
      if (id === 'local') throw new Rejection('cannot-delete-local-node')
      this.get(id)
      const used = this.db.prepare(`SELECT 1 FROM resources WHERE node_id=?
        UNION ALL SELECT 1 FROM workbench_spaces_v2 WHERE json_extract(data_json,'$.defaultNodeId')=?
        UNION ALL SELECT 1 FROM workbench_spaces_v2 s,json_each(s.data_json,'$.mcpNodeIds') n WHERE n.value=?
        UNION ALL SELECT 1 FROM workflows w,json_tree(w.definition_json,'$.steps') n WHERE n.value=?
          AND (n.key IN ('nodeId','hostNodeId') OR n.path GLOB '*.leaseNodeIds' OR n.path GLOB '*.mcpNodeIds')
        LIMIT 1`).get(id, id, id, id)
      if (used || this.db.prepare('SELECT 1 FROM node_leases WHERE node_id=?').get(id)) throw new Rejection('node-in-use')
      this.db.prepare('DELETE FROM nodes WHERE id=?').run(id)
    })
  }
  private held(id: string) {
    return this.db
      .prepare(
        "SELECT 1 FROM node_leases WHERE node_id=? AND released_at IS NULL AND status IN ('active','unverified')"
      )
      .get(id)
  }
  async testConnection(id: string): Promise<Node> {
    const node = this.get(id)
    let status: Node['status'] = 'online'
    try {
      if (node.transport.kind === 'http') {
        const response = await fetch(nodeUrl(node, 'health'), { headers: headers(node, this.credential), signal: AbortSignal.timeout(15_000), redirect: 'error' })
        if (!response.ok || !WorkerIdentity.safeParse(await response.json().catch(() => null)).success) status = 'degraded'
      } else if (node.transport.kind !== 'local') {
        await commandBytes(node, ['true'], '', 10_000)
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'node-credential-unavailable') throw error
      status = 'offline'
    }
    this.setConnectionStatus(node, status)
    return this.get(id)
  }

  setConnectionStatus(node: Node, status: Node['status']): void {
    // A probe of the old address may finish after an operator edits the node.
    const now = Date.now()
    const result = this.db.prepare(`UPDATE nodes SET status=?, last_seen_at=CASE WHEN ?='offline' THEN last_seen_at ELSE ? END,
      updated_at=? WHERE id=? AND transport_json=?`).run(status, status, now, now, node.id, JSON.stringify(node.transport))
    if (!result.changes) throw new Rejection('node-changed')
  }
}
