import { resourceMcpServers } from './resource-mcp'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  AGENT_KINDS,
  AgentKind,
  agentDescriptor,
  WorkerReceipt,
  WorkbenchSpaceV2,
  WorkflowDefinition,
  workflowHostNodes,
  type WorkRun,
  type StepRun,
  type WorkflowStepSpec,
  type WorkflowAgentSpec
} from '@conclave/protocol'
import type { ConversationService } from './conversation-service'
import { agentOutputs } from './agent-outputs'
import { nodeAgentCommand } from './node-transport'
import type { AgentCommand } from './agent-command'
import type { NodeMesh, MeshReceipt } from './node-mesh'
import { runInTransaction } from './sqlite-transaction'
import { Rejection } from './rejection'
import {
  agentOf,
  currentSteps,
  definitionOf,
  readStepRun,
  readWorkRun,
  quotaContinuation,
  routedPast,
  schedulingSteps,
  stepPrerequisitesReady
} from './run-records'
import { recomputeStepAndRunState } from './run-state'
import {
  pinDigests,
  protectedInputs,
  registerOutput,
  renderInputText,
  renderParameters,
  resolveInputs,
  validateProtectedInstruction
} from './workflow-inputs'
import { matterResourceIds, workspaceForStep } from './run-workspace'

const terminal = (status: WorkRun['status']) => status === 'succeeded' || status === 'failed' || status === 'cancelled'
function readTargetNode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const parsed: unknown = JSON.parse(raw)
  return parsed !== null && typeof parsed === 'object' && 'targetNodeId' in parsed && typeof parsed.targetNodeId === 'string'
    ? parsed.targetNodeId
    : null
}

type StartRun = {
  spaceId: string
  matterId?: string | null
  workflowId: string
  requestId: string
  triggerId?: string | null
  targetNodeId?: string
}

function resolveWorkflowHost(def: WorkflowDefinition, targetHost: string): WorkflowDefinition {
  return {
    ...def,
    steps: def.steps.map((step) => {
      if (step.kind === 'agent') return { ...step, agent: { ...step.agent, hostNodeId: targetHost } }
      if (step.kind === 'parallel') {
        return {
          ...step,
          lanes: step.lanes.map((lane) => ({ ...lane, agent: { ...lane.agent, hostNodeId: targetHost } }))
        }
      }
      if (step.kind === 'exec') return { ...step, exec: { ...step.exec, nodeId: targetHost } }
      return step
    })
  }
}

type EngineChat = Pick<
  ConversationService,
  'setWorkflowLaunch' | 'get' | 'create' | 'submit' | 'send' | 'continue' | 'stop' | 'chatPage' | 'sentRef'
>

export class RunEngine {
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight = new Map<string, Promise<void>>()
  private stopping = false
  private passes = new Set<Promise<void>>()

  constructor(
    private db: DatabaseSync,
    private mesh: NodeMesh,
    private chats: EngineChat,
    private home: string,
    private changed: (runId: string) => void = () => {}
  ) {
    chats.setWorkflowLaunch(
      (id) => {
        const row = db
          .prepare(
            `SELECT s.id FROM step_runs s JOIN work_runs w ON w.id=s.run_id WHERE conversation_id=?
        AND s.status NOT IN ('succeeded','failed','cancelled') AND w.status NOT IN ('succeeded','failed','cancelled') ORDER BY s.rowid DESC LIMIT 1`
          )
          .get(id)
        if (!row) return null
        const step = readStepRun(db, String(row.id))
        const run = readWorkRun(db, step.runId)
        const agent = agentOf(definitionOf(run, step), step.laneKey)
        if (!agent) return null
        const host = mesh.get(step.hostNodeId)
        if (!host.supportsAgentHost || host.transport.kind === 'core') throw new Rejection('unsupported-agent-host')
        const readOnly = agent.permissionMode === 'readOnly' || agent.permissionMode === 'plan'
        const servers = [
          ...mesh.agentServers(agent.mcpNodeIds, readOnly, run.spaceId, { runId: run.id, stepRunId: step.id }),
          ...resourceMcpServers(db, home, run.spaceId, agent.resourceIds ?? matterResourceIds(db, run), readOnly, {
            runId: run.id,
            stepRunId: step.id
          })
        ]
        return {
          servers,
          command: (command: AgentCommand) => {
            const live = readStepRun(db, step.id)
            if (
              terminal(live.status) ||
              live.humanPending ||
              live.nodeVerificationPending ||
              !stepPrerequisitesReady(db, step.id) ||
              live.leaseNodeIds.some(
                (nodeId) =>
                  !db
                    .prepare(
                      "SELECT 1 FROM node_leases WHERE step_run_id=? AND node_id=? AND status='active' AND released_at IS NULL"
                    )
                    .get(live.id, nodeId)
              )
            )
              throw new Rejection('step-dispatch-blocked')
            return nodeAgentCommand(host, [command.command, ...command.args])
          }
        }
      },
      (id) => {
        const row = db
          .prepare(
            `SELECT sp.data_json FROM step_runs s JOIN workbench_spaces_v2 sp ON sp.id=s.space_id
        WHERE s.conversation_id=? ORDER BY s.rowid DESC LIMIT 1`
          )
          .get(id)
        return row ? WorkbenchSpaceV2.parse(JSON.parse(String(row.data_json))) : null
      }
    )
  }

  usesWorktree(dir: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM worktree_allocations a JOIN step_runs s ON s.id=a.step_run_id
      WHERE a.worktree_path=? AND s.status NOT IN ('succeeded','failed','cancelled')`
        )
        .get(dir)
    )
  }

  start(input: StartRun): WorkRun {
    const run = runInTransaction(this.db, () => {
      const existing = this.db.prepare('SELECT id, data_json FROM work_runs WHERE request_id=?').get(input.requestId)
      if (existing) {
        const prior = readWorkRun(this.db, String(existing.id))
        const priorTarget = readTargetNode(existing.data_json)
        if (
          prior.spaceId !== input.spaceId ||
          prior.workflowId !== input.workflowId ||
          prior.matterId !== (input.matterId ?? null) ||
          prior.triggerId !== (input.triggerId ?? null) ||
          (priorTarget !== null || input.targetNodeId !== undefined) && priorTarget !== (input.targetNodeId ?? null)
        )
          throw new Rejection('run-request-conflict')
        return prior
      }
      const spaceRow = this.db.prepare('SELECT data_json FROM workbench_spaces_v2 WHERE id=?').get(input.spaceId)
      if (!spaceRow) throw new Rejection('space-not-found')
      const space = WorkbenchSpaceV2.parse(JSON.parse(String(spaceRow.data_json)))
      const row = this.db
        .prepare('SELECT definition_json FROM workflows WHERE id=? AND (space_id IS NULL OR space_id=?)')
        .get(input.workflowId, input.spaceId)
      if (!row) throw new Rejection('workflow-not-found')
      const rawDef = WorkflowDefinition.parse(JSON.parse(String(row.definition_json)))
      const spaceDefault = this.mesh.get(space.defaultNodeId)
      const targetHost = input.targetNodeId ?? (spaceDefault.transport.kind !== 'core' && spaceDefault.id !== 'local' ? spaceDefault.id : undefined)
      if (targetHost) {
        const entry = this.mesh.get(targetHost)
        if (entry.allowedSpaces && !entry.allowedSpaces.includes(space.id)) throw new Rejection('node-not-in-space')
      }
      const hosts = workflowHostNodes(rawDef)
      const def = targetHost && hosts.length === 1 && (input.targetNodeId || hosts[0] === 'local')
        ? resolveWorkflowHost(rawDef, targetHost)
        : rawDef
      const id = randomUUID()
      const now = Date.now()
      this.db
        .prepare(
          `INSERT INTO work_runs(id,space_id,matter_id,workflow_id,request_id,trigger_id,status,current_step_key,max_hops,data_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?)`
        )
        .run(
          id,
          input.spaceId,
          input.matterId ?? null,
          def.id,
          input.requestId,
          input.triggerId ?? null,
          def.steps[0]!.key,
          def.peerPolicy?.maxHops ?? 12,
          JSON.stringify({ workflowSnapshot: def, ...(input.targetNodeId ? { targetNodeId: input.targetNodeId } : {}) }),
          now,
          now
        )
      const run = readWorkRun(this.db, id)
      for (const step of def.steps) {
        const lanes = step.kind === 'parallel' ? step.lanes.map((l) => l.key) : [null]
        for (const lane of lanes) this.insertStep(run, step, lane, 1)
      }
      return run
    })
    this.changed(run.id)
    return run
  }

  private insertStep(run: WorkRun, def: WorkflowStepSpec, lane: string | null, attempt: number): StepRun {
    const agent = agentOf(def, lane)
    const exec = def.kind === 'exec' ? def.exec : undefined
    const host = agent?.hostNodeId ?? exec?.nodeId ?? 'local'
    const node = this.mesh.get(host)
    if (node.transport.kind === 'core') throw new Rejection('unsupported-agent-host')
    const leases = new Set([...(agent?.leaseNodeIds ?? []), ...(agent?.mcpNodeIds ?? [])])
    if ((def.kind !== 'gate' && node.leaseMode === 'exclusive') || exec?.requiresLease) leases.add(host)
    for (const id of new Set([host, ...leases])) {
      const entry = this.mesh.get(id)
      if (entry.allowedSpaces && !entry.allowedSpaces.includes(run.spaceId)) throw new Rejection('node-not-in-space')
    }
    const candidate = agent && run.workflowSnapshot.peerPolicy?.enabled ? (lane ?? def.key) : null
    const occupied =
      candidate &&
      this.db
        .prepare(
          "SELECT 1 FROM step_runs WHERE run_id=? AND peer_id=? AND status NOT IN ('failed','cancelled','succeeded')"
        )
        .get(run.id, candidate)
    const peer = occupied ? null : candidate
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO step_runs(id,run_id,space_id,step_key,lane_key,attempt,status,host_node_id,lease_node_ids_json,peer_id)
      VALUES(?,?,?,?,?,?,'queued',?,?,?)`
      )
      .run(id, run.id, run.spaceId, def.key, lane, attempt, host, JSON.stringify([...leases]), peer)
    return readStepRun(this.db, id)
  }

  approve(stepRunId: string): StepRun {
    const result = runInTransaction(this.db, () => {
      const step = readStepRun(this.db, stepRunId)
      const run = readWorkRun(this.db, step.runId)
      const def = definitionOf(run, step)
      if (
        terminal(run.status) ||
        def.kind !== 'gate' ||
        step.status !== 'waiting_human' ||
        !stepPrerequisitesReady(this.db, step.id)
      )
        throw new Rejection('gate-not-awaiting-approval')
      const pins = pinDigests(resolveInputs(this.db, run.id, def.gate.pinInputs))
      this.db
        .prepare(
          "UPDATE step_runs SET approved_gate_digests_json=?,human_pending=0,status='succeeded',ended_at=? WHERE id=?"
        )
        .run(JSON.stringify(pins), Date.now(), step.id)
      recomputeStepAndRunState(this.db, run.id, step.id)
      return readStepRun(this.db, step.id)
    })
    this.changed(result.runId)
    return result
  }

  setHumanPending(id: string, pending: boolean): StepRun {
    const step = runInTransaction(this.db, () => {
      const s = readStepRun(this.db, id)
      if (terminal(s.status) || terminal(readWorkRun(this.db, s.runId).status)) throw new Rejection('step-inactive')
      if (!pending && definitionOf(readWorkRun(this.db, s.runId), s).kind === 'gate')
        throw new Rejection('gate-needs-approval')
      this.db.prepare('UPDATE step_runs SET human_pending=? WHERE id=?').run(Number(pending), id)
      recomputeStepAndRunState(this.db, s.runId, id)
      return readStepRun(this.db, id)
    })
    this.changed(step.runId)
    return step
  }

  private endAttempt(step: StepRun) {
    this.db
      .prepare(
        "UPDATE step_runs SET status='cancelled',ended_at=? WHERE id=? AND status NOT IN ('succeeded','cancelled','failed')"
      )
      .run(Date.now(), step.id)
    this.db.prepare("UPDATE peer_messages SET status='dropped' WHERE to_step_run_id=? AND status='queued'").run(step.id)
    recomputeStepAndRunState(this.db, step.runId, step.id)
    this.mesh.releaseStep(step.id)
  }

  private manualConfirmation(id: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM step_runs s JOIN node_leases l ON l.step_run_id=s.id
      WHERE s.id=? AND l.status='released' AND l.verify_note IS NOT NULL AND l.released_at>=s.started_at
      AND NOT EXISTS(SELECT 1 FROM node_leases current WHERE current.step_run_id=s.id AND
        (current.released_at IS NULL OR current.heartbeat_at > l.released_at))`
        )
        .get(id)
    )
  }

  private restart(run: WorkRun, source: StepRun, target: string): StepRun {
    const defs = run.workflowSnapshot.steps
    const pos = (key: string) => defs.findIndex((d) => d.key === key)
    const forward = pos(target) > pos(source.stepKey)
    const reset = currentSteps(this.db, run.id).filter((s) => {
      const index = pos(s.stepKey)
      if (!forward && target === source.stepKey && s.stepKey === source.stepKey) return s.id === source.id
      return forward
        ? index >= pos(source.stepKey) && index < pos(target)
        : index >= pos(target) && (index <= pos(source.stepKey) || s.startedAt !== null || s.status !== 'queued')
    })
    for (const s of reset) {
      if (!terminal(s.status) && s.startedAt !== null) {
        if (s.conversationId) {
          const exists = this.db.prepare('SELECT 1 FROM conversations WHERE id=?').get(s.conversationId)
          if (exists && this.chats.get(s.conversationId).sessionId) throw new Rejection('step-operation-active')
        } else if (
          definitionOf(run, s).kind === 'exec' &&
          (this.inFlight.has(s.id) || !this.manualConfirmation(s.id))
        ) {
          throw new Rejection('step-verification-required')
        }
      }
      if (
        this.db.prepare("SELECT 1 FROM node_leases WHERE step_run_id=? AND status='unverified'").get(s.id) ||
        s.nodeVerificationPending ||
        (s.externalRunId && !terminal(s.status))
      )
        throw new Rejection('step-verification-required')
    }
    reset.forEach((s) => this.endAttempt(s))
    if (forward) {
      const routed = [...new Set([...routedPast(this.db, run.id), ...reset.map((s) => s.id)])]
      this.db
        .prepare("UPDATE work_runs SET data_json=json_set(data_json,'$.routedPast',json(?)) WHERE id=?")
        .run(JSON.stringify(routed), run.id)
    } else {
      for (const s of reset) this.insertStep(run, definitionOf(run, s), s.laneKey, s.attempt + 1)
    }
    this.db
      .prepare("UPDATE work_runs SET status='queued',current_step_key=?,updated_at=? WHERE id=?")
      .run(target, Date.now(), run.id)
    const next = currentSteps(this.db, run.id).find(
      (s) => s.stepKey === target && (s.laneKey === source.laneKey || target !== source.stepKey)
    )
    if (!next) throw new Rejection('unknown-workflow-step')
    recomputeStepAndRunState(this.db, run.id, next.id)
    return next
  }

  verifyStep(id: string, note: string, outcome: 'failed' | 'succeeded'): StepRun {
    return runInTransaction(this.db, () => {
      const step = readStepRun(this.db, id)
      const run = readWorkRun(this.db, step.runId)
      if (
        !note.trim() ||
        terminal(step.status) ||
        terminal(run.status) ||
        definitionOf(run, step).kind !== 'exec' ||
        !step.startedAt ||
        step.externalRunId ||
        this.inFlight.has(id) ||
        (!step.nodeVerificationPending && !this.manualConfirmation(id)) ||
        this.db.prepare("SELECT 1 FROM node_leases WHERE step_run_id=? AND status='unverified'").get(id)
      )
        throw new Rejection('step-verification-unavailable')
      this.db
        .prepare("INSERT INTO domain_events(stream_id,type,payload,created_at) VALUES(?,'step.verified',?,?)")
        .run(id, JSON.stringify({ outcome, note, inputDigests: step.inputDigests, attempt: step.attempt }), Date.now())
      this.db.prepare('UPDATE step_runs SET node_verification_pending=0 WHERE id=?').run(id)
      recomputeStepAndRunState(this.db, run.id, id)
      this.finish(run, step, { status: outcome, outputs: [], error: outcome === 'failed' ? note : undefined })
      return readStepRun(this.db, id)
    })
  }

  retry(id: string): StepRun {
    const next = runInTransaction(this.db, () => {
      const step = readStepRun(this.db, id)
      const run = readWorkRun(this.db, step.runId)
      const def = definitionOf(run, step)
      if (
        routedPast(this.db, run.id).includes(id) ||
        !currentSteps(this.db, run.id).some((s) => s.id === id) ||
        step.attempt > def.maxRetries
      )
        throw new Rejection('step-retry-limit')
      return this.restart(run, step, def.onFailStep ?? step.stepKey)
    })
    this.changed(next.runId)
    return next
  }

  async cancel(id: string): Promise<WorkRun> {
    const run = readWorkRun(this.db, id)
    if (terminal(run.status)) return run
    const closed = new Set<string>()
    for (const s of currentSteps(this.db, id).filter((s) => !terminal(s.status))) {
      if (s.externalRunId) {
        if (!(await this.mesh.close(s.id))) throw new Rejection('external-run-active')
        closed.add(s.externalRunId)
      }
      if (s.conversationId && this.db.prepare('SELECT id FROM conversations WHERE id=?').get(s.conversationId))
        await this.chats.stop(s.conversationId)
    }
    runInTransaction(this.db, () => {
      if (terminal(readWorkRun(this.db, id).status)) return
      // A step may start while another worker or daemon is confirming cancellation.
      const active = currentSteps(this.db, id).filter((s) => !terminal(s.status))
      for (const s of active) {
        if (s.externalRunId && !closed.has(s.externalRunId)) throw new Rejection('external-run-active')
        if (
          s.conversationId &&
          (this.inFlight.has(s.id) ||
            (this.db.prepare('SELECT id FROM conversations WHERE id=?').get(s.conversationId) &&
              this.chats.get(s.conversationId).sessionId))
        )
          throw new Rejection('step-operation-active')
        if (
          !s.externalRunId &&
          !s.conversationId &&
          (s.nodeVerificationPending || (s.startedAt !== null && definitionOf(run, s).kind === 'exec')) &&
          (this.inFlight.has(s.id) || !this.manualConfirmation(s.id))
        )
          throw new Rejection('step-verification-required')
      }
      for (const s of active) this.endAttempt(s)
      this.db.prepare("UPDATE work_runs SET status='cancelled',updated_at=? WHERE id=?").run(Date.now(), id)
    })
    this.changed(id)
    return readWorkRun(this.db, id)
  }

  startScheduler(): void {
    if (this.timer) return
    this.stopping = false
    const advance = () => {
      void this.tick().catch((error) => console.error('[conclave-core] run scheduler', error))
    }
    this.timer = setInterval(advance, 500)
    this.timer.unref()
    advance()
  }

  async stopScheduler(): Promise<void> {
    this.stopping = true
    clearInterval(this.timer)
    this.timer = undefined
    await Promise.allSettled(this.passes)
  }

  tick(): Promise<void> {
    if (this.stopping) return Promise.resolve()
    const pass = this.advanceReady().finally(() => this.passes.delete(pass))
    this.passes.add(pass)
    return pass
  }

  private async advanceReady(): Promise<void> {
    await this.mesh.reconcileLeases()
    if (this.stopping) return
    const rows = this.db
      .prepare(
        `SELECT w.id FROM work_runs w WHERE w.status NOT IN ('succeeded','cancelled','failed') OR
      EXISTS(SELECT 1 FROM step_runs s WHERE s.run_id=w.id AND s.status NOT IN ('succeeded','cancelled','failed'))
      ORDER BY w.created_at,w.rowid`
      )
      .all()
    for (const row of rows) {
      const run = readWorkRun(this.db, String(row.id))
      for (const s of schedulingSteps(this.db, run.id)) {
        if (terminal(s.status) || this.inFlight.has(s.id)) continue
        const stopped = terminal(run.status)
        if (!stopped && (s.humanPending || !stepPrerequisitesReady(this.db, s.id))) continue
        const action = stopped ? this.retire(run, s) : this.advance(run, s)
        const work = action
          .catch((error: unknown) => {
            const live = readStepRun(this.db, s.id)
            if (
              error instanceof Error &&
              error.message === 'step-dispatch-blocked' &&
              !live.externalRunId &&
              definitionOf(run, live).kind === 'exec'
            ) {
              this.db.prepare('UPDATE step_runs SET started_at=NULL WHERE id=?').run(live.id)
              recomputeStepAndRunState(this.db, run.id, live.id)
              return
            }
            if (
              !stopped &&
              !terminal(live.status) &&
              !live.nodeVerificationPending &&
              !live.humanPending &&
              !this.stopping
            )
              this.finish(run, live, {
                status: 'failed',
                outputs: [],
                error:
                  error instanceof Rejection ? error.reason : error instanceof Error ? error.message : String(error)
              })
          })
          .finally(() => this.inFlight.delete(s.id))
        this.inFlight.set(s.id, work)
      }
    }
    await Promise.all(this.inFlight.values())
  }

  private async retire(run: WorkRun, step: StepRun): Promise<void> {
    if (step.externalRunId && !(await this.mesh.close(step.id))) return
    if (
      step.startedAt &&
      definitionOf(run, step).kind === 'exec' &&
      !step.externalRunId &&
      !this.manualConfirmation(step.id)
    ) {
      if (!step.nodeVerificationPending) this.mesh.unverifyStep(step.id, 'non-idempotent-operation')
      return
    }
    if (step.conversationId && this.db.prepare('SELECT 1 FROM conversations WHERE id=?').get(step.conversationId))
      await this.chats.stop(step.conversationId)
    runInTransaction(this.db, () => this.endAttempt(step))
    this.changed(run.id)
  }

  private async advance(run: WorkRun, step: StepRun): Promise<void> {
    const def = definitionOf(run, step)
    if (def.kind === 'gate') {
      this.db.prepare('UPDATE step_runs SET started_at=COALESCE(started_at,?) WHERE id=?').run(Date.now(), step.id)
      this.setHumanPending(step.id, true)
      return
    }
    if (step.startedAt !== null) {
      const recorded = this.db
        .prepare('SELECT json_extract(data_json, ?) receipt FROM work_runs WHERE id=?')
        .get('$.receipts.' + step.id, run.id)?.receipt
      if (typeof recorded === 'string') {
        if (!step.humanPending && !step.nodeVerificationPending && step.status !== 'waiting_verification')
          this.finish(run, step, WorkerReceipt.parse(JSON.parse(recorded)))
        return
      }
    }
    if (step.startedAt !== null && def.kind === 'exec') {
      // A reconciled non-idempotent operation may be explicitly retried in a new attempt only.
      if (!step.externalRunId && (step.nodeVerificationPending || this.manualConfirmation(step.id))) return
      const receipt = await this.mesh.recover(step.id)
      if (receipt.status === 'succeeded' || receipt.status === 'failed') this.finish(run, step, receipt)
      return
    }
    if (step.nodeVerificationPending || step.status === 'waiting_verification') return
    const acquired = runInTransaction(this.db, () => {
      if (!step.peerId && run.workflowSnapshot.peerPolicy?.enabled && (def.kind === 'parallel' || def.kind === 'agent'))
        this.db.prepare('UPDATE step_runs SET peer_id=? WHERE id=?').run(step.laneKey ?? def.key, step.id)
      const ok = this.mesh.acquire(run.id, step.id)
      recomputeStepAndRunState(this.db, run.id, step.id)
      return ok
    })
    if (!acquired) {
      if (step.status !== 'waiting_node' && readStepRun(this.db, step.id).status === 'waiting_node') this.changed(run.id)
      return
    }
    const agent = agentOf(def, step.laneKey)
    if (step.startedAt !== null && agent) {
      await this.observeAgent(run, step)
      return
    }
    const exec = def.kind === 'exec' ? def.exec : undefined
    const spec = agent ?? exec
    if (!spec) throw new Rejection('unknown-workflow-step')
    const bound = resolveInputs(this.db, run.id, spec.inputs)
    const pinned = protectedInputs(this.db, run, spec.requiresGates, bound)
    const paths = new Map<string, string>()
    const verifiedInputs: { path: string; digest: string }[] = []
    for (const input of bound) {
      const { artifact } = input
      const stage = pinned.has(input.name) || step.hostNodeId !== artifact.nodeId
      const path = stage ? await this.mesh.stage(artifact, step.hostNodeId) : artifact.uriOrPath
      paths.set(input.name, path)
      if (stage && artifact.digest) verifiedInputs.push({ path, digest: artifact.digest })
    }
    const used = new Set<string>()
    const protectedOperation = pinned.size > 0
    const params = renderParameters(exec?.params ?? {}, paths, protectedOperation, used)
    const command = exec?.command?.map((arg, i) => {
      if (
        protectedOperation &&
        i > 0 &&
        !/^--?[a-z][a-z0-9-]*$/i.test(arg) &&
        !/^\{\{inputs\.[a-z][a-zA-Z0-9_]*\.uriOrPath\}\}$/.test(arg)
      )
        throw new Rejection('unpinned-protected-input')
      return renderInputText(arg, paths, used)
    })
    if (protectedOperation && agent) validateProtectedInstruction(agent.instructionSuffix)
    const instruction = renderInputText(agent?.instructionSuffix ?? '', paths, used)
    if ([...pinned].some((name) => !used.has(name))) throw new Rejection('unpinned-protected-input')
    const ids = exec
      ? exec.cwdResourceId
        ? [exec.cwdResourceId]
        : []
      : (agent?.resourceIds ?? matterResourceIds(this.db, run))
    const workspace = await workspaceForStep(this.db, this.home, run, step, ids)
    const digests = Object.fromEntries(
      bound.flatMap(({ key, artifact }) => (artifact.digest ? [[key, artifact.digest]] : []))
    )
    const claimed = runInTransaction(this.db, () => {
      const live = readStepRun(this.db, step.id)
      if (
        this.stopping ||
        terminal(readWorkRun(this.db, run.id).status) ||
        live.startedAt !== null ||
        terminal(live.status) ||
        live.humanPending ||
        live.nodeVerificationPending ||
        !stepPrerequisitesReady(this.db, step.id) ||
        !this.mesh.acquire(run.id, step.id)
      )
        return false
      const nowBound = resolveInputs(this.db, run.id, spec.inputs)
      protectedInputs(this.db, run, spec.requiresGates, nowBound)
      if (nowBound.length !== bound.length || nowBound.some((b, i) => b.artifact.id !== bound[i]?.artifact.id))
        return false
      this.db
        .prepare(
          "UPDATE step_runs SET started_at=?,peer_state=CASE WHEN peer_id IS NOT NULL THEN 'active' ELSE NULL END,input_digests_json=? WHERE id=?"
        )
        .run(Date.now(), JSON.stringify(digests), step.id)
      recomputeStepAndRunState(this.db, run.id, step.id)
      return true
    })
    if (!claimed) return
    this.changed(run.id)
    if (exec) {
      const receipt = await this.mesh.execute(step.id, {
        nodeId: exec.nodeId,
        capabilityId: exec.capabilityId,
        command,
        params,
        cwd: workspace.projects[0] ?? workspace.references[0],
        inputDigests: digests,
        verifiedInputs
      })
      if (receipt.status === 'succeeded' || receipt.status === 'failed') this.finish(run, step, receipt)
    } else if (agent) {
      await this.launchAgent(run, step, agent, workspace, instruction || def.title)
    }
  }

  private async launchAgent(
    run: WorkRun,
    step: StepRun,
    agent: WorkflowAgentSpec,
    workspace: { projects: string[]; references: string[] },
    instruction: string
  ) {
    const reuse = agent.reuseConversationFromStep
    const prior = reuse ? currentSteps(this.db, run.id).filter((s) => s.stepKey === reuse && s.conversationId) : []
    if (reuse && prior.length !== 1) throw new Rejection('ambiguous-source-conversation')
    const id = prior[0]?.conversationId ?? randomUUID()
    this.db.prepare('UPDATE step_runs SET conversation_id=? WHERE id=?').run(id, step.id)
    if (reuse) {
      const source = prior[0]!
      const previous = agentOf(definitionOf(run, source), source.laneKey)
      if (
        !previous ||
        previous.hostNodeId !== agent.hostNodeId ||
        previous.permissionMode !== agent.permissionMode ||
        (agent.agent !== 'auto' && agent.agent !== this.chats.get(id).agent)
      )
        throw new Rejection('incompatible-conversation-reuse')
      // A fresh stage receives this attempt's MCP binding, even when the chat already has an idle process.
      await this.chats.stop(id)
      await this.chats.continue(id)
      await this.chats.send(id, instruction, [], false, false, step.id)
      return
    }
    const defaults = this.db
      .prepare("SELECT json_extract(data_json,'$.defaultAgent') agent FROM workbench_spaces_v2 WHERE id=?")
      .get(run.spaceId)
    const selected = AgentKind.safeParse(defaults?.agent)
    const kind = agent.agent === 'auto' ? (selected.success ? selected.data : AGENT_KINDS[0]) : agent.agent
    await this.chats.create(
      kind,
      workspace.projects,
      agent.permissionMode === 'bypass',
      {
        model: agent.model ?? undefined,
        effort: agent.effort ?? undefined,
        permissionMode:
          agent.permissionMode === 'readOnly'
            ? agentDescriptor(kind).readOnlyMode
            : agent.permissionMode === 'autoEdit'
              ? 'acceptEdits'
              : agent.permissionMode,
        spaceId: run.spaceId,
        readOnly: agent.permissionMode === 'readOnly',
        deferStart: true,
        referencePaths: workspace.references
      },
      id
    )
    await this.chats.submit(id, { ref: step.id, text: instruction })
  }

  private async observeAgent(run: WorkRun, step: StepRun) {
    if (!step.conversationId) {
      this.mesh.unverifyStep(step.id, 'agent-launch-interrupted')
      return
    }
    const chat = this.chats.get(step.conversationId)
    if (chat.initialMessage?.phase === 'uncertain') {
      this.mesh.unverifyStep(step.id, 'agent-delivery-uncertain')
      return
    }
    if (chat.initialMessage?.phase === 'failed')
      throw new Rejection('agent-start-failed', chat.initialMessage.error ?? undefined)
    if (step.peerId) return
    if (!this.chats.sentRef(chat.id, step.id, step.startedAt ?? 0)) return
    // Compare only turns opened after this step's own outgoing message, including reused conversations.
    const items = this.chats.chatPage(chat.id).items
    let ref = step.id
    for (let index = 0; index < items.length; index++) {
      const turn = items.find((i) => i.kind === 'turn' && i.id === `turn:${ref}`)
      if (!turn || turn.kind !== 'turn') return
      if (turn.state === 'completed') {
        const outputs = await agentOutputs(this.home, chat, ref, items, definitionOf(run, step).outputs)
        // Chat records and their immutable snapshots live on the core even for a remote agent.
        this.finish(run, step, { status: 'succeeded', outputs }, 'local')
        return
      }
      const limit = items.find((i) => i.stageId === turn.stageId && i.kind === 'usageLimit' && i.id === `limit:${ref}`)
      if (!limit) throw new Rejection('agent-turn-failed', turn.error ?? undefined)
      const resume = quotaContinuation(this.db, chat.id, limit.stageId, limit.id)
      if (!resume || resume.status === 'starting' || resume.status === 'waiting') return
      if (resume.status !== 'started') throw new Rejection('quota-resume-unavailable')
      ref = 'schedule:' + resume.id
    }
  }

  failPeerAttempt(stepRunId: string, reason: string): void {
    const step = readStepRun(this.db, stepRunId)
    if (!step.peerId) throw new Rejection('not-a-peer-step')
    this.finish(readWorkRun(this.db, step.runId), step, { status: 'failed', outputs: [], error: reason })
  }

  private finish(run: WorkRun, step: StepRun, receipt: MeshReceipt, outputNode = step.hostNodeId) {
    runInTransaction(this.db, () => {
      const live = readStepRun(this.db, step.id)
      if (
        live.status === 'cancelled' ||
        live.status === 'failed' ||
        !currentSteps(this.db, run.id).some((s) => s.id === live.id)
      )
        return
      if (
        !terminal(live.status) &&
        (live.humanPending || live.nodeVerificationPending || live.status === 'waiting_verification')
      ) {
        this.db
          .prepare('UPDATE work_runs SET data_json=json_set(data_json,?,json(?)) WHERE id=?')
          .run('$.receipts.' + step.id, JSON.stringify(receipt), run.id)
        return
      }
      const def = definitionOf(run, step)
      if (def.kind !== 'exec') outputNode = 'local'
      if (receipt.status === 'succeeded') {
        for (const out of receipt.outputs) {
          const declared = def.outputs.find((o) => o.name === out.outputName)
          if (declared && declared.kind !== out.kind) throw new Rejection('artifact-output-kind-mismatch')
          registerOutput(this.db, run, step, out, 1, outputNode)
        }
        for (const out of def.outputs) {
          if (
            !this.db
              .prepare('SELECT 1 FROM artifacts WHERE step_run_id=? AND output_name=? AND kind=?')
              .get(step.id, out.name, out.kind)
          )
            throw new Rejection('missing-step-output', out.name)
        }
      }
      if (terminal(live.status)) return
      const canRoute = !terminal(readWorkRun(this.db, run.id).status)
      this.db
        .prepare('UPDATE step_runs SET status=?,error=?,exit_code=?,ended_at=? WHERE id=?')
        .run(
          receipt.status,
          receipt.error?.slice(0, 4000) ?? null,
          receipt.status === 'succeeded' ? 0 : 1,
          Date.now(),
          step.id
        )
      if (receipt.status === 'failed')
        this.db
          .prepare("UPDATE peer_messages SET status='dropped' WHERE to_step_run_id=? AND status='queued'")
          .run(step.id)
      this.mesh.releaseStep(step.id)
      if (canRoute && receipt.status === 'failed' && live.attempt <= def.maxRetries) {
        try {
          this.restart(run, live, def.onFailStep ?? def.key)
        } catch (error) {
          if (
            !(
              error instanceof Rejection &&
              ['step-verification-required', 'step-operation-active'].includes(error.reason)
            )
          )
            throw error
          recomputeStepAndRunState(this.db, run.id, step.id)
        }
      } else recomputeStepAndRunState(this.db, run.id, step.id)
    })
    this.changed(run.id)
  }
}
