import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  Sha256,
  WorkerClosed,
  WorkerIdentity,
  WorkerRequest,
  WorkerRun,
  type Artifact,
  type Node,
  type WorkerOutput,
  type WorkerReceipt
} from '@conclave/protocol'
import type { WorkflowMcpBinding } from '@conclave/protocol'
import { NodeRegistry } from './node-registry'
import { agentOf, definitionOf, readStepRun, readWorkRun, stepPrerequisitesReady } from './run-records'
import { executableRun, latestAttempt } from './run-state'
import { matterResourceIds } from './run-workspace'
import { resolveInputs, protectedInputs } from './workflow-inputs'
import { WorkflowCatalog } from './workflow-catalog'
import { Rejection } from './rejection'
import { commandBytes, executeCommand, fetchArtifact, headers, nodeUrl, stageBytes } from './node-transport'
import { runInTransaction } from './sqlite-transaction'
import { recomputeStepAndRunState } from './run-state'
import { mcpCommand } from './mcp-command'
import type { AgentMcpServer } from './agent-command'

export type MeshOutput = WorkerOutput
export type MeshReceipt = Omit<WorkerReceipt, 'status'> & { status: WorkerReceipt['status'] | 'waiting_verification' }
export type MeshCommand = {
  nodeId: string
  command?: string[]
  capabilityId?: string
  params: Record<string, unknown>
  cwd?: string
  inputDigests: Record<string, string>
  verifiedInputs?: Array<{ path: string; digest: string }>
}
type Options = { credential?: (key: string) => string | undefined; runChanged?: (runId: string) => void }
const running: MeshReceipt = { status: 'running', outputs: [] }
const uncertain: MeshReceipt = { status: 'waiting_verification', outputs: [] }

export class NodeMesh extends NodeRegistry {
  constructor(
    db: DatabaseSync,
    private readonly home: string,
    private readonly options: Options = {}
  ) {
    super(db, options.runChanged)
  }

  private authorizedAgent(binding: WorkflowMcpBinding) {
    const active = this.db
      .prepare(
        `SELECT 1 FROM step_runs s JOIN work_runs w ON w.id=s.run_id
      WHERE s.id=? AND s.run_id=? AND s.status IN ('running','waiting_peer') AND w.status IN ${executableRun}
        AND s.started_at IS NOT NULL AND s.human_pending=0 AND s.node_verification_pending=0 AND s.peer_state IS NOT 'done'
        AND ${latestAttempt}
        AND NOT EXISTS (SELECT 1 FROM peer_messages m WHERE m.to_step_run_id=s.id AND m.status='uncertain')
        AND NOT EXISTS (SELECT 1 FROM node_leases l WHERE l.step_run_id=s.id AND l.status='unverified')
        AND NOT EXISTS (SELECT 1 FROM json_each(s.lease_node_ids_json) n WHERE NOT EXISTS
          (SELECT 1 FROM node_leases l WHERE l.node_id=n.value AND l.step_run_id=s.id AND l.status='active' AND l.released_at IS NULL))`
      )
      .get(binding.stepRunId, binding.runId)
    if (!active || !stepPrerequisitesReady(this.db, binding.stepRunId)) throw new Rejection('node-mcp-step-inactive')
    const step = readStepRun(this.db, binding.stepRunId)
    const run = readWorkRun(this.db, binding.runId)
    const agent = agentOf(definitionOf(run, step), step.laneKey)
    if (!agent) throw new Rejection('node-mcp-step-inactive')
    return { step, run, agent, readOnly: agent.permissionMode === 'readOnly' || agent.permissionMode === 'plan' }
  }
  resolveNodeMcp(id: string, binding: WorkflowMcpBinding) {
    const { run, agent, readOnly } = this.authorizedAgent(binding)
    if (!agent.mcpNodeIds.includes(id)) throw new Rejection('node-mcp-not-bound')
    const node = this.get(id)
    this.admit(node, run.spaceId)
    return { node, readOnly }
  }
  resolveResourceMcp(id: string, binding: WorkflowMcpBinding) {
    const { run, agent, step, readOnly } = this.authorizedAgent(binding)
    if (!(agent.resourceIds ?? matterResourceIds(this.db, run)).includes(id))
      throw new Rejection('resource-mcp-not-bound')
    const resource = new WorkflowCatalog(this.db).resource(id)
    if (resource.spaceId !== null && resource.spaceId !== run.spaceId) throw new Rejection('resource-space-mismatch')
    const node = this.get(resource.nodeId)
    this.admit(node, run.spaceId)
    if (node.leaseMode === 'exclusive' && !step.leaseNodeIds.includes(node.id))
      throw new Rejection('resource-node-lease-required')
    return { resource, node, readOnly: readOnly || resource.defaultAccess === 'read_only' }
  }

  agentServers(
    nodeIds: readonly string[],
    readOnly: boolean,
    spaceId: string,
    binding: WorkflowMcpBinding
  ): AgentMcpServer[] {
    return [...new Set(nodeIds)].flatMap((id) => {
      const node = this.get(id)
      this.admit(node, spaceId)
      return node.mcpServices.map((service) => ({
        type: 'stdio' as const,
        name: id + '_' + service.id,
        ...mcpCommand(
          '--home',
          this.home,
          '--node',
          id,
          '--node-service',
          service.id,
          '--workflow-step',
          JSON.stringify(binding),
          ...(readOnly ? ['--read-only'] : [])
        )
      }))
    })
  }
  private admit(node: Node, spaceId: string) {
    if (node.allowedSpaces && !node.allowedSpaces.includes(spaceId)) throw new Rejection('node-space-forbidden')
  }
  async stage(artifact: Artifact, dstNodeId: string) {
    const digest = Sha256.parse(artifact.digest)
    const src = this.get(artifact.nodeId),
      dst = this.get(dstNodeId)
    this.admit(src, artifact.spaceId)
    this.admit(dst, artifact.spaceId)
    const shared = src.sharedMountRoot && src.sharedMountRoot === dst.sharedMountRoot
    const relative = shared && path.relative(src.sharedMountRoot!, artifact.uriOrPath)
    const onMount = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    if (onMount && dst.transport.kind === 'http') {
      const response = await fetch(nodeUrl(dst, 'stage-shared'), {
        method: 'POST',
        headers: { ...headers(dst, this.options.credential), 'content-type': 'application/json' },
        body: JSON.stringify({ path: artifact.uriOrPath, digest }),
        signal: AbortSignal.timeout(60_000),
        redirect: 'error'
      })
      if (!response.ok) throw new Error('artifact-digest-mismatch')
      return z.object({ path: z.string().min(1) }).parse(await response.json()).path
    }
    const bytes = onMount
      ? await fetchArtifact(dst, { uriOrPath: artifact.uriOrPath, digest }, this.options.credential)
      : await fetchArtifact(src, { uriOrPath: artifact.uriOrPath, digest }, this.options.credential)
    return stageBytes(dst, this.home, bytes, digest, this.options.credential)
  }
  private requireDispatch(stepRunId: string, nodeId: string, digests: Record<string, string>) {
    const row = this.step(stepRunId)
    this.admit(this.get(nodeId), String(row.space_id))
    recomputeStepAndRunState(this.db, String(row.run_id), stepRunId)
    const allowed = this.db
      .prepare(
        `SELECT 1 FROM step_runs s JOIN work_runs w ON w.id=s.run_id
      WHERE s.id=? AND s.host_node_id=? AND s.status='running' AND w.status NOT IN ('cancelled','failed','succeeded','waiting_verification')
      AND s.human_pending=0 AND s.node_verification_pending=0 AND s.peer_state IS NOT 'done'
      AND s.attempt=(SELECT MAX(a.attempt) FROM step_runs a WHERE a.run_id=s.run_id AND a.step_key=s.step_key AND a.lane_key IS s.lane_key)
      AND NOT EXISTS(SELECT 1 FROM json_each(s.lease_node_ids_json) n WHERE NOT EXISTS(
        SELECT 1 FROM node_leases l WHERE l.node_id=n.value AND l.step_run_id=s.id AND l.status='active' AND l.released_at IS NULL))`
      )
      .get(stepRunId, nodeId)
    if (!allowed) throw new Rejection('step-dispatch-blocked')
    const step = readStepRun(this.db, stepRunId)
    const run = readWorkRun(this.db, step.runId)
    const def = definitionOf(run, step)
    if (def.kind !== 'exec') throw new Rejection('step-dispatch-blocked')
    const current = resolveInputs(this.db, run.id, def.exec.inputs)
    protectedInputs(this.db, run, def.exec.requiresGates, current)
    if (current.some((input) => input.artifact.digest !== (digests[input.key] ?? null)))
      throw new Rejection('unpinned-protected-input')
  }
  private request(node: Node, endpoint: string, instance?: string, method = 'GET', body?: WorkerRequest) {
    return fetch(nodeUrl(node, endpoint), {
      method,
      headers: { ...headers(node, this.options.credential, instance), 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error'
    })
  }
  async testConnection(id: string): Promise<Node> {
    const node = this.get(id)
    let status: Node['status'] = 'online'
    try {
      if (node.transport.kind === 'http') {
        const response = await this.request(node, 'health')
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

  async execute(stepRunId: string, invocation: MeshCommand): Promise<MeshReceipt> {
    const node = this.get(invocation.nodeId)
    this.admit(node, String(this.step(stepRunId).space_id))
    const capability = node.capabilities.find((c) => c.id === invocation.capabilityId)
    if (invocation.capabilityId && !capability) throw new Error('node-capability-not-found')
    if (this.step(stepRunId).external_run_id) return this.recover(stepRunId)
    if (node.transport.kind === 'http') {
      if (!capability?.idempotentByCallerRunId) throw new Error('worker-requires-idempotent-capability')
      const health = await this.request(node, 'health')
      if (!health.ok) throw new Error('node-health-unavailable')
      const { workerInstanceId } = WorkerIdentity.parse(await health.json())
      const request = WorkerRequest.parse({
        capabilityId: capability.id,
        params: invocation.params,
        digest: invocation.inputDigests,
        verifiedInputs: invocation.verifiedInputs
      })
      const externalId = randomUUID()
      const created = runInTransaction(this.db, () => {
        this.requireDispatch(stepRunId, node.id, invocation.inputDigests)
        return this.db
          .prepare(
            'UPDATE step_runs SET external_run_id=?,worker_instance_id=?,input_digests_json=? WHERE id=? AND external_run_id IS NULL'
          )
          .run(externalId, workerInstanceId, JSON.stringify(invocation.inputDigests), stepRunId).changes
      })
      if (!created) return this.recover(stepRunId)
      try {
        const res = await this.request(node, 'runs/' + externalId, workerInstanceId, 'PUT', request)
        return await this.interpret(stepRunId, res, workerInstanceId)
      } catch {
        return running
      }
    }
    const argv = invocation.command ?? capability?.command
    if (!argv?.length) throw new Error('node-command-required')
    const params = { ...invocation.params }
    for (const input of invocation.verifiedInputs ?? []) {
      const bytes = await fetchArtifact(node, { uriOrPath: input.path, digest: input.digest }, this.options.credential)
      await stageBytes(node, this.home, bytes, input.digest, this.options.credential)
    }
    runInTransaction(this.db, () => {
      this.requireDispatch(stepRunId, node.id, invocation.inputDigests)
      this.db
        .prepare('UPDATE step_runs SET input_digests_json=? WHERE id=?')
        .run(JSON.stringify(invocation.inputDigests), stepRunId)
    })
    const heartbeat = setInterval(() => this.heartbeat(stepRunId), 30_000)
    heartbeat.unref()
    try {
      const receipt = await executeCommand(node, argv, params, capability?.timeoutMs ?? 600_000, invocation.cwd)
      // Register durable files even when a subsequent attempt overwrites its original output path.
      for (const output of receipt.outputs) {
        const bytes = await fetchArtifact(node, output, this.options.credential)
        output.uriOrPath = await stageBytes(node, this.home, bytes, output.digest, this.options.credential)
      }
      return receipt
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'node-command-unknown'
      if (
        (node.transport.kind === 'ssh' && reason.startsWith('node-command-exit 255:')) ||
        reason === 'node-command-timeout'
      ) {
        this.unverifyStep(stepRunId, reason)
        return uncertain
      }
      return { status: 'failed', outputs: [], error: reason }
    } finally {
      clearInterval(heartbeat)
    }
  }
  private async interpret(id: string, response: Response, instance: string): Promise<MeshReceipt> {
    const body: unknown = await response.json().catch(() => null)
    const identity = WorkerIdentity.safeParse(body)
    if (!identity.success || identity.data.workerInstanceId !== instance) {
      this.unverifyStep(id, 'worker-instance-mismatch')
      return uncertain
    }
    if (response.ok) {
      const parsed = WorkerRun.safeParse(body)
      if (!parsed.success) {
        this.unverifyStep(id, 'invalid-worker-receipt')
        return uncertain
      }
      const receipt = parsed.data
      if (receipt.status === 'running') this.heartbeat(id)
      return receipt
    }
    if (response.status >= 500) return running
    const reason = z.object({ error: z.string() }).safeParse(body)
    if (reason.success && reason.data.error === 'run-closed')
      return { status: 'failed', outputs: [], error: 'run-closed' }
    this.unverifyStep(id, reason.success ? reason.data.error : 'worker-invalid-receipt')
    return uncertain
  }
  async recover(stepRunId: string): Promise<MeshReceipt> {
    const row = this.step(stepRunId)
    if (!row.external_run_id || !row.worker_instance_id) {
      this.unverifyStep(stepRunId, 'non-idempotent-operation')
      return uncertain
    }
    const node = this.get(String(row.host_node_id)),
      instance = String(row.worker_instance_id)
    try {
      const response = await this.request(node, 'runs/' + row.external_run_id, instance)
      if (response.status === 404) {
        const who = WorkerIdentity.safeParse(await response.json().catch(() => null))
        if (!who.success || who.data.workerInstanceId !== instance) {
          this.unverifyStep(stepRunId, 'worker-instance-mismatch')
          return uncertain
        }
        // Fence a delayed PUT before declaring the original submission absent.
        if (await this.close(stepRunId)) {
          // A late PUT might have won and already finished before the close fence.
          const terminal = await this.request(node, 'runs/' + row.external_run_id, instance)
          if (terminal.ok || terminal.status !== 404) return this.interpret(stepRunId, terminal, instance)
          const closedIdentity = WorkerIdentity.safeParse(await terminal.json())
          if (!closedIdentity.success || closedIdentity.data.workerInstanceId !== instance) {
            this.unverifyStep(stepRunId, 'worker-instance-mismatch')
            return uncertain
          }
          return { status: 'failed', outputs: [], error: 'run-closed' }
        }
        return this.step(stepRunId).node_verification_pending ? uncertain : running
      }
      return await this.interpret(stepRunId, response, instance)
    } catch {
      return running
    }
  }
  async close(stepRunId: string): Promise<boolean> {
    const row = this.step(stepRunId)
    if (!row.external_run_id || !row.worker_instance_id) return false
    const instance = String(row.worker_instance_id),
      node = this.get(String(row.host_node_id))
    try {
      const response = await this.request(node, 'runs/' + row.external_run_id + '/close', instance, 'POST')
      const body: unknown = await response.json().catch(() => null),
        who = WorkerIdentity.safeParse(body)
      if (!who.success || who.data.workerInstanceId !== instance) {
        this.unverifyStep(stepRunId, 'worker-instance-mismatch')
        return false
      }
      return response.ok && WorkerClosed.safeParse(body).success
    } catch {
      return false
    }
  }
  private probePass: Promise<void> | null = null
  private nextProbeAt = 0
  async reconcileLeases(): Promise<void> {
    this.expire()
    if (this.probePass) return this.probePass
    if (Date.now() < this.nextProbeAt) return
    this.nextProbeAt = Date.now() + 5000
    const rows = this.db.prepare("SELECT id FROM node_leases WHERE status='unverified' AND released_at IS NULL").all()
    this.probePass = Promise.all(rows.map((row) => this.verifyLease(String(row.id)))).then(() => {})
    try {
      await this.probePass
    } finally {
      this.probePass = null
    }
  }

  async verifyLease(id: string): Promise<boolean> {
    const lease = this.lease(id)
    if (lease.status !== 'unverified') return lease.status === 'released'
    const node = this.get(lease.nodeId),
      probe = node.idleProbe
    if (!probe) return false
    const step = this.step(lease.stepRunId)
    if (step.external_run_id) {
      if (!(await this.close(lease.stepRunId))) return false
    } else {
      const receipt = this.db
        .prepare('SELECT json_extract(data_json, ?) status FROM work_runs WHERE id=?')
        .get('$.receipts.' + lease.stepRunId + '.status', lease.runId)
      if (receipt?.status !== 'succeeded' && receipt?.status !== 'failed') return false
    }
    try {
      let body: unknown
      if (node.transport.kind === 'http') {
        const response = await this.request(node, probe.httpPath ?? '/idle-probe')
        if (!response.ok) return false
        body = await response.json()
      } else if (probe.command) body = JSON.parse((await commandBytes(node, probe.command, '', 10_000)).toString())
      else if (probe.httpPath && node.transport.kind === 'local') {
        const endpoint = new URL(probe.httpPath, 'http://127.0.0.1:8765')
        const response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
        if (!response.ok) return false
        body = await response.json()
      } else if (probe.httpPath && node.transport.kind === 'ssh') {
        const endpoint = new URL(probe.httpPath, 'http://127.0.0.1:8765')
        if (endpoint.origin !== 'http://127.0.0.1:8765') return false
        body = JSON.parse(
          (await commandBytes(node, ['curl', '--fail', '--silent', endpoint.href], '', 10_000)).toString()
        )
      } else return false
      if (!idleProbeMatches(probe.requiredEquals, body)) return false
      return this.forceReleaseLease(id, 'external-job-closed-and-node-idle', true)
    } catch {
      return false
    }
  }
}
export function idleProbeMatches(required: Record<string, string | number | boolean>, response: unknown) {
  const body = z.record(z.string(), z.unknown()).safeParse(response)
  return (
    body.success &&
    Object.entries(required).length > 0 &&
    Object.entries(required).every(([key, expected]) => Object.hasOwn(body.data, key) && body.data[key] === expected)
  )
}
