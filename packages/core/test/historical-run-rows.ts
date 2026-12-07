import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { Artifact, StepRun, WorkRun } from '@conclave/protocol'
import { Rejection } from '../src/rejection'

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
