import type { DatabaseSync } from 'node:sqlite'
import { readWorkRun, schedulingSteps, stepPrerequisitesReady } from './run-records'
import { runInTransaction } from './sqlite-transaction'

export const executableRun = "('running','waiting_peer','waiting_node','waiting_human')"
export const terminalStatus = "('succeeded','cancelled','failed')"
export const latestAttempt = `s.attempt = (SELECT MAX(prev.attempt) FROM step_runs prev WHERE prev.run_id = s.run_id
  AND prev.step_key = s.step_key AND prev.lane_key IS s.lane_key)`
const verificationBlocker = `s.node_verification_pending = 1
  OR EXISTS (SELECT 1 FROM node_leases l WHERE l.step_run_id = s.id AND l.status = 'unverified')
  OR EXISTS (SELECT 1 FROM peer_messages m WHERE m.to_step_run_id = s.id AND m.status = 'uncertain')`
const missingLease = `EXISTS (SELECT 1 FROM json_each(s.lease_node_ids_json) needed
  LEFT JOIN nodes n ON n.id = needed.value
  WHERE (n.id IS NULL OR n.lease_mode = 'exclusive')
  AND NOT EXISTS (SELECT 1 FROM node_leases l WHERE l.node_id = needed.value AND l.step_run_id = s.id
    AND l.status = 'active' AND l.released_at IS NULL))`
export const wakeablePeer = `s.status = 'waiting_peer' AND s.human_pending = 0 AND s.peer_state IS NOT 'done'
  AND s.started_at IS NOT NULL AND ${latestAttempt} AND NOT (${verificationBlocker}) AND NOT ${missingLease}`

// Log append and the write intent share a SQLite writer lock in PeerBus.beforeWrite.
function revokeUnwritten(db: DatabaseSync, runId: string): void {
  db.prepare(
    `UPDATE peer_messages AS m SET status = CASE WHEN EXISTS
    (SELECT 1 FROM step_runs s JOIN work_runs w ON w.id=s.run_id WHERE s.id=m.to_step_run_id
      AND (s.status IN ${terminalStatus} OR w.status IN ${terminalStatus} OR s.peer_state='done' OR NOT (${latestAttempt})))
    THEN 'dropped' ELSE 'queued' END, delivered_stage_id = NULL
    WHERE m.run_id=? AND m.status IN ('queued','delivering') AND NOT EXISTS
    (SELECT 1 FROM domain_events e WHERE e.stream_id=m.id AND e.type='peer.out')
    AND EXISTS (SELECT 1 FROM step_runs s JOIN work_runs w ON w.id=s.run_id WHERE s.id=m.to_step_run_id
      AND (s.status != 'waiting_peer' OR w.status NOT IN ${executableRun} OR s.peer_state='done' OR NOT (${latestAttempt})))`
  ).run(runId)
}

function convergeIdleLanes(db: DatabaseSync, runId: string): void {
  const groups = db
    .prepare(
      `SELECT s.step_key FROM step_runs s WHERE s.run_id=? AND ${latestAttempt}
    GROUP BY s.step_key HAVING COUNT(*) = COUNT(s.peer_id)
    AND SUM(CASE WHEN s.status IN ('succeeded','waiting_peer') AND s.peer_state IN ('idle','done') THEN 0 ELSE 1 END)=0
    AND SUM(CASE WHEN EXISTS(SELECT 1 FROM peer_messages m WHERE m.to_step_run_id=s.id AND m.status IN
      ('queued','delivering','uncertain')) THEN 1 ELSE 0 END)=0`
    )
    .all(runId)
  for (const { step_key } of groups) {
    db.prepare(
      `UPDATE step_runs AS s SET status='succeeded',peer_state='done',ended_at=? WHERE s.run_id=?
      AND s.step_key=? AND s.status='waiting_peer' AND ${latestAttempt}`
    ).run(Date.now(), runId, String(step_key))
  }
}

export function recomputeStepAndRunState(db: DatabaseSync, runId: string, stepRunId: string): void {
  runInTransaction(db, () => {
    const run = db.prepare('SELECT status,current_step_key FROM work_runs WHERE id=?').get(runId)
    if (!run) return
    if (['succeeded', 'cancelled', 'failed'].includes(String(run.status))) {
      revokeUnwritten(db, runId)
      return
    }
    const row = db
      .prepare(
        `SELECT s.id FROM step_runs s WHERE s.id=? AND s.run_id=? AND ${latestAttempt}
      AND s.status NOT IN ${terminalStatus} AND s.peer_state IS NOT 'done'`
      )
      .get(stepRunId, runId)
    if (row) {
      const ready = stepPrerequisitesReady(db, stepRunId)
      db.prepare(
        `UPDATE step_runs AS s SET status=CASE
        WHEN s.human_pending=1 THEN 'waiting_human'
        WHEN ${verificationBlocker} THEN 'waiting_verification'
        WHEN ?=0 THEN 'queued'
        WHEN ${missingLease} THEN 'waiting_node'
        WHEN s.started_at IS NULL THEN 'queued'
        WHEN s.peer_id IS NOT NULL AND s.peer_state IS NOT 'active' THEN 'waiting_peer'
        ELSE 'running' END WHERE s.id=?`
      ).run(Number(ready), stepRunId)
    }
    revokeUnwritten(db, runId)
    convergeIdleLanes(db, runId)
    db.prepare(
      `UPDATE node_leases SET status='released',released_at=? WHERE run_id=? AND status='active' AND released_at IS NULL
      AND EXISTS(SELECT 1 FROM step_runs s WHERE s.id=node_leases.step_run_id AND s.peer_id IS NOT NULL AND s.status='succeeded')`
    ).run(Date.now(), runId)
    const steps = schedulingSteps(db, runId)
    const states = new Set<string>(steps.map((step) => step.status))
    const status = [
      'failed',
      'cancelled',
      'waiting_human',
      'waiting_verification',
      'running',
      'waiting_node',
      'waiting_peer',
      'queued',
      'succeeded'
    ].find((state) => states.has(state))
    const currentKey = steps.find((step) => step.status !== 'succeeded')?.stepKey ?? steps.at(-1)?.stepKey ?? null
    if (status && (status !== run.status || run.current_step_key !== currentKey)) {
      const now = Date.now()
      db.prepare('UPDATE work_runs SET status=?,current_step_key=?,updated_at=? WHERE id=?').run(
        status,
        currentKey,
        now,
        runId
      )
      if (status === 'succeeded') {
        const { workflowSnapshot, matterId, spaceId } = readWorkRun(db, runId)
        const target = workflowSnapshot.onSuccessStage
        if (target && matterId) {
          db.prepare(`UPDATE matters SET stage=?, updated_at=MAX(?,updated_at+1),
            data_json=json_set(data_json,'$.stage',?,'$.updatedAt',MAX(?,updated_at+1))
            WHERE id=? AND space_id=? AND archived_at IS NULL AND EXISTS
            (SELECT 1 FROM workbench_spaces_v2 w, json_each(w.data_json,'$.stages') stage
             WHERE w.id=matters.space_id AND json_extract(stage.value,'$.key')=?)`)
            .run(target, now, target, now, matterId, spaceId, target)
        }
      }
    }
    revokeUnwritten(db, runId)
  })
}
