import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { Artifact, StepRun, WorkRun, type WorkflowAgentSpec, type WorkflowStepSpec } from '@conclave/protocol'
import { Rejection } from './rejection'

function requiredRow(db: DatabaseSync, table: 'work_runs' | 'step_runs' | 'artifacts', id: string) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id)
  if (!row) throw new Rejection('not-found', `Unknown ${table} id: ${id}`)
  return row
}

function json(value: SQLOutputValue | undefined) {
  return JSON.parse(String(value))
}

export function readWorkRun(db: DatabaseSync, id: string): WorkRun {
  const row = requiredRow(db, 'work_runs', id)
  return WorkRun.parse({
    ...json(row.data_json),
    id: row.id,
    spaceId: row.space_id,
    matterId: row.matter_id,
    workflowId: row.workflow_id,
    requestId: row.request_id,
    triggerId: row.trigger_id,
    status: row.status,
    currentStepKey: row.current_step_key,
    maxHops: row.max_hops,
    hopsUsed: row.hops_used,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  })
}

export function readStepRun(db: DatabaseSync, id: string): StepRun {
  const row = requiredRow(db, 'step_runs', id)
  return StepRun.parse({
    id: row.id,
    runId: row.run_id,
    spaceId: row.space_id,
    stepKey: row.step_key,
    laneKey: row.lane_key,
    attempt: row.attempt,
    status: row.status,
    peerId: row.peer_id,
    peerState: row.peer_state,
    hostNodeId: row.host_node_id,
    leaseNodeIds: json(row.lease_node_ids_json),
    conversationId: row.conversation_id,
    externalRunId: row.external_run_id,
    workerInstanceId: row.worker_instance_id,
    nodeVerificationPending: Boolean(row.node_verification_pending),
    humanPending: Boolean(row.human_pending),
    inputDigests: json(row.input_digests_json),
    approvedGateDigests: json(row.approved_gate_digests_json),
    exitCode: row.exit_code,
    outputSummary: row.output_summary,
    error: row.error,
    startedAt: row.started_at,
    endedAt: row.ended_at
  })
}

export function readArtifact(db: DatabaseSync, id: string): Artifact {
  const row = requiredRow(db, 'artifacts', id)
  return Artifact.parse({
    id: row.id,
    spaceId: row.space_id,
    matterId: row.matter_id,
    runId: row.run_id,
    stepRunId: row.step_run_id,
    nodeId: row.node_id,
    outputName: row.output_name,
    revision: row.revision,
    kind: row.kind,
    title: row.title,
    uriOrPath: row.uri_or_path,
    digest: row.digest,
    metadata: json(row.metadata_json),
    createdAt: row.created_at
  })
}

export function currentSteps(db: DatabaseSync, runId: string): StepRun[] {
  return db
    .prepare(
      `SELECT id FROM step_runs s WHERE run_id=? AND attempt=(
    SELECT MAX(attempt) FROM step_runs WHERE run_id=s.run_id AND step_key=s.step_key AND lane_key IS s.lane_key)
    ORDER BY s.rowid`
    )
    .all(runId)
    .map((row) => readStepRun(db, String(row.id)))
}

export function routedPast(db: DatabaseSync, runId: string): string[] {
  return db
    .prepare("SELECT value FROM work_runs, json_each(data_json, '$.routedPast') WHERE work_runs.id=?")
    .all(runId)
    .map((row) => String(row.value))
}

export function schedulingSteps(db: DatabaseSync, runId: string): StepRun[] {
  const routed = new Set(routedPast(db, runId))
  return currentSteps(db, runId).filter((s) => !routed.has(s.id))
}

export function definitionOf(run: WorkRun, step: StepRun): WorkflowStepSpec {
  const def = run.workflowSnapshot.steps.find((s) => s.key === step.stepKey)
  if (!def) throw new Rejection('unknown-workflow-step')
  return def
}

export function agentOf(def: WorkflowStepSpec, lane: string | null): WorkflowAgentSpec | undefined {
  if (def.kind === 'agent') return def.agent
  if (def.kind === 'parallel') {
    const spec = def.lanes.find((l) => l.key === lane)
    if (!spec) throw new Rejection('unknown-workflow-lane')
    return spec.agent
  }
  return undefined
}

export function stepPrerequisitesReady(db: DatabaseSync, stepRunId: string): boolean {
  const step = readStepRun(db, stepRunId)
  const run = readWorkRun(db, step.runId)
  const previousKeys = run.workflowSnapshot.steps
    .slice(
      0,
      run.workflowSnapshot.steps.findIndex((s) => s.key === step.stepKey)
    )
    .map((s) => s.key)
  if (!previousKeys.length) return true
  const steps = currentSteps(db, run.id)
  const routed = new Set(routedPast(db, run.id))
  return previousKeys.every((key) => {
    const lanes = steps.filter((s) => s.stepKey === key)
    return lanes.length > 0 && lanes.every((s) => s.status === 'succeeded' || routed.has(s.id))
  })
}

export function quotaContinuation(db: DatabaseSync, conversationId: string, stageId: string, limitItemId: string) {
  const row = db
    .prepare(
      `SELECT id,status FROM scheduled_runs WHERE json_extract(target,'$.conversationId')=?
        AND COALESCE(json_extract(target,'$.stageId'),json_extract(target,'$.resumes.stageId'))=?
        AND COALESCE(json_extract(target,'$.itemId'),json_extract(target,'$.resumes.itemId'))=?
        ORDER BY created_at DESC,rowid DESC LIMIT 1`
    )
    .get(conversationId, stageId, limitItemId)
  return row ? { id: String(row.id), status: String(row.status) } : null
}
