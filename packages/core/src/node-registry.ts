import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { Node, NodeLease } from '@conclave/protocol'
import { z } from 'zod'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'
import { recomputeStepAndRunState } from './run-state'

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
const unpackLease = (row: Row) =>
  NodeLease.parse({
    id: row.id,
    nodeId: row.node_id,
    runId: row.run_id,
    stepRunId: row.step_run_id,
    holderLabel: row.holder_label,
    status: row.status,
    acquiredAt: row.acquired_at,
    heartbeatAt: row.heartbeat_at,
    expiresAt: row.expires_at,
    releasedAt: row.released_at,
    verifyNote: row.verify_note
  })
const ttl = 120_000

export class NodeRegistry {
  constructor(protected readonly db: DatabaseSync, private readonly runChanged?: (runId: string) => void) {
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
      if (used) throw new Rejection('node-in-use')
      this.db.prepare("DELETE FROM node_leases WHERE node_id=? AND status='released'").run(id)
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
  leases(nodeId?: string) {
    return this.db
      .prepare('SELECT * FROM node_leases WHERE (? IS NULL OR node_id=?) ORDER BY acquired_at,id')
      .all(nodeId ?? null, nodeId ?? null)
      .map(unpackLease)
  }
  protected lease(id: string) {
    const row = this.db.prepare('SELECT * FROM node_leases WHERE id=?').get(id)
    if (!row) throw new Rejection('lease-not-found')
    return unpackLease(row)
  }
  protected step(id: string) {
    const row = this.db.prepare('SELECT * FROM step_runs WHERE id=?').get(id)
    if (!row) throw new Rejection('step-run-not-found')
    return row
  }
  acquire(runId: string, stepRunId: string) {
    return runInTransaction(this.db, () => {
      const step = this.step(stepRunId)
      if (step.run_id !== runId) throw new Rejection('lease-run-mismatch')
      if (
        step.node_verification_pending ||
        step.human_pending ||
        ['succeeded', 'failed', 'cancelled'].includes(String(step.status))
      )
        return false
      const nodeIds = z.array(z.string()).parse(json(step.lease_node_ids_json))
      const nodes = [...new Set(nodeIds)].map((id) => this.get(id))
      for (const node of nodes) {
        if (node.allowedSpaces && !node.allowedSpaces.includes(String(step.space_id)))
          throw new Rejection('node-space-forbidden')
        const open = this.db
          .prepare(
            "SELECT step_run_id,status FROM node_leases WHERE node_id=? AND released_at IS NULL AND status IN ('unverified','active')"
          )
          .all(node.id)
        const mine = open.find((lease) => lease.step_run_id === stepRunId)
        if (mine?.status === 'unverified') return false
        if (!mine && open.length >= (node.leaseMode === 'exclusive' ? 1 : node.maxConcurrency)) return false
      }
      const now = Date.now()
      for (const node of nodes) {
        const renewed = this.db
          .prepare(
            "UPDATE node_leases SET expires_at=?,heartbeat_at=? WHERE node_id=? AND step_run_id=? AND status='active' AND released_at IS NULL"
          )
          .run(now + ttl, now, node.id, stepRunId)
        if (!renewed.changes)
          this.db
            .prepare(
              `INSERT INTO node_leases (id,node_id,run_id,step_run_id,holder_label,status,acquired_at,heartbeat_at,expires_at)
           VALUES(?,?,?,?,?,'active',?,?,?)`
            )
            .run(randomUUID(), node.id, runId, stepRunId, String(step.step_key), now, now, now + ttl)
      }
      recomputeStepAndRunState(this.db, runId, stepRunId)
      return true
    })
  }

  protected heartbeat(stepRunId: string) {
    const now = Date.now()
    this.db
      .prepare(
        "UPDATE node_leases SET heartbeat_at=?,expires_at=? WHERE step_run_id=? AND status='active' AND released_at IS NULL"
      )
      .run(now, now + ttl, stepRunId)
  }

  releaseStep(stepRunId: string) {
    runInTransaction(this.db, () => {
      if (this.db.prepare("SELECT 1 FROM node_leases WHERE step_run_id=? AND status='unverified'").get(stepRunId))
        return
      this.db
        .prepare("UPDATE node_leases SET status='released',released_at=? WHERE step_run_id=? AND status='active'")
        .run(Date.now(), stepRunId)
      recomputeStepAndRunState(this.db, String(this.step(stepRunId).run_id), stepRunId)
    })
  }
  private markUnverified(stepRunId: string, note: string) {
    const runId = String(this.step(stepRunId).run_id)
    const leases = this.db
      .prepare("UPDATE node_leases SET status='unverified',verify_note=? WHERE step_run_id=? AND status='active'")
      .run(note, stepRunId)
    const step = this.db.prepare('UPDATE step_runs SET node_verification_pending=1 WHERE id=? AND node_verification_pending=0').run(stepRunId)
    if (!step.changes && !leases.changes) return
    recomputeStepAndRunState(this.db, runId, stepRunId)
    return runId
  }
  unverifyStep(stepRunId: string, note: string) {
    const changed = runInTransaction(this.db, () => this.markUnverified(stepRunId, note))
    if (changed) this.runChanged?.(changed)
  }
  expire() {
    const changed = runInTransaction(this.db, () => {
      const rows = this.db
        .prepare("SELECT DISTINCT step_run_id FROM node_leases WHERE status='active' AND expires_at<=?")
        .all(Date.now())
      return new Set(rows.map(row => this.markUnverified(String(row.step_run_id), 'lease-expired')))
    })
    for (const runId of changed) if (runId) this.runChanged?.(runId)
  }
  forceReleaseLease(id: string, note: string, onlyIfUnverified = false) {
    if (!note.trim()) throw new Rejection('lease-release-note-required')
    const changed = runInTransaction(this.db, () => {
      const lease = this.lease(id)
      if (lease.status === 'released' || (onlyIfUnverified && lease.status !== 'unverified')) return
      this.db
        .prepare("UPDATE node_leases SET status='released',released_at=?,verify_note=? WHERE id=?")
        .run(Date.now(), note.slice(0, 1000), id)
      if (
        !this.db.prepare("SELECT 1 FROM node_leases WHERE step_run_id=? AND status='unverified'").get(lease.stepRunId)
      ) {
        this.db.prepare('UPDATE step_runs SET node_verification_pending=0 WHERE id=?').run(lease.stepRunId)
      }
      recomputeStepAndRunState(this.db, lease.runId, lease.stepRunId)
      return lease.runId
    })
    if (changed) this.runChanged?.(changed)
    return Boolean(changed)
  }
}
