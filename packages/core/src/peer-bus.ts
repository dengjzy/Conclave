import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { PeerBinding, PeerMember, PeerMessage, PeerReceipt, type RpcParsedParams } from '@conclave/protocol'
import { readAuthorizedFile } from './artifact-file'
import { ChatLog } from './chat-log'
import type { ChatStage, PeerWriteGate } from './chat-host'
import type { ConversationService } from './conversation-service'
import { sha256, snapshot } from './node-transport'
import type { OutboxStore } from './outbox-store'
import type { OutboxWorker } from './outbox-worker'
import { Rejection } from './rejection'
import { readArtifact, stepPrerequisitesReady } from './run-records'
import { executableRun, latestAttempt, recomputeStepAndRunState, terminalStatus, wakeablePeer } from './run-state'

type Send = RpcParsedParams<'peer.send'>
type Published = Send['outputs'][number] & { uriOrPath: string; digest: string }
type Chats = Pick<ConversationService, 'observePeerChat' | 'sendPeer'> & {
  get(id: string): { workspacePath: string; projectPaths: string[] }
  stages(id: string): Array<{ id: string }>
}
const enabled = "json_extract(w.data_json,'$.workflowSnapshot.peerPolicy.enabled') IS 1"
const activeStep = `s.human_pending=0 AND s.status IN ('running','waiting_peer')
  AND s.peer_state IS NOT 'done' AND ${latestAttempt}
  AND EXISTS (SELECT 1 FROM work_runs w WHERE w.id=s.run_id AND w.status IN ${executableRun} AND ${enabled})`

const Message = z.object({
  id: z.string(),
  run_id: z.string(),
  space_id: z.string(),
  from_step_run_id: z.string(),
  to_step_run_id: z.string(),
  from_peer: z.string(),
  to_peer: z.string(),
  body: z.string(),
  status: PeerReceipt.shape.status,
  request_fingerprint: z.string(),
  published_artifact_ids_json: z.string(),
  delivered_stage_id: z.string().nullable(),
  hop_number: z.number()
})
type Message = z.infer<typeof Message>

function fingerprint(request: Send): string {
  const outputs = request.outputs.map(({ kind, outputName, path, title }) => ({ kind, outputName, path, title }))
  const canonical = {
    artifactIds: [...request.artifactIds].sort(),
    body: request.body,
    outputs,
    toPeer: request.toPeer
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

export class PeerBus {
  private readonly db: DatabaseSync

  constructor(
    private readonly outbox: OutboxStore,
    private readonly worker: OutboxWorker,
    private readonly chats: Chats,
    private readonly sessionsRoot: string,
    private readonly snapshotRoot: string,
    private readonly changed: (runId: string) => void = () => {},
    private readonly failedAttempt?: (stepRunId: string, reason: string) => void
  ) {
    this.db = outbox.database()
    // A crash after appending out(ref) can precede commit of the SQLite write intent.
    this.outbox.transaction(() => {
      const interrupted = this.db
        .prepare(
          `SELECT m.*,s.conversation_id FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id
        WHERE m.status='delivering' AND m.delivered_stage_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM domain_events e WHERE e.stream_id=m.id AND e.type='peer.out')`
        )
        .all()
      for (const row of interrupted) {
        const message = Message.parse(row)
        const stageId = message.delivered_stage_id
        if (stageId && this.log(message, String(row.conversation_id), stageId).out) {
          this.outbox.recordEvent(message.id, 'peer.out', { stageId, conversationId: row.conversation_id })
        }
      }
    })
    chats.observePeerChat({
      tracks: (stage, ref) => this.tracks(stage.conversationId, ref),
      turn: (stage, ref, settled, failed) => this.observeTurn(stage, ref, settled, failed),
      exit: (stage) => this.stageExited(stage)
    })
    worker.register('peer.deliver', async (effect) =>
      this.deliver(z.object({ messageId: z.string() }).parse(JSON.parse(effect.payload)).messageId)
    )
  }

  binding(conversationId: string): PeerBinding | null {
    const row = this.db
      .prepare(
        `SELECT s.id AS stepRunId,s.conversation_id AS conversationId,s.run_id AS runId,s.peer_id AS peerId
      FROM step_runs s JOIN work_runs w ON w.id=s.run_id WHERE s.conversation_id=? AND s.peer_id IS NOT NULL
      AND ${enabled} AND s.status NOT IN ${terminalStatus} AND w.status NOT IN ${terminalStatus} AND ${latestAttempt}
      ORDER BY s.rowid DESC LIMIT 1`
      )
      .get(conversationId)
    return row ? PeerBinding.parse(row) : null
  }

  private requireBinding(binding: PeerBinding) {
    const row = this.db
      .prepare(
        `SELECT s.id,s.space_id,w.matter_id FROM step_runs s JOIN work_runs w ON w.id=s.run_id
      WHERE s.id=? AND s.run_id=? AND s.peer_id=? AND s.conversation_id=? AND ${enabled}`
      )
      .get(binding.stepRunId, binding.runId, binding.peerId, binding.conversationId)
    if (!row) throw new Rejection('peer-binding-invalid')
    return { spaceId: String(row.space_id), matterId: typeof row.matter_id === 'string' ? row.matter_id : null }
  }

  messages(runId: string) {
    return this.db.prepare(`SELECT id,run_id AS runId,space_id AS spaceId,from_step_run_id AS fromStepRunId,
      to_step_run_id AS toStepRunId,from_peer AS fromPeer,to_peer AS toPeer,hop_number AS hopNumber,
      idempotency_key AS idempotencyKey,request_fingerprint AS requestFingerprint,body,status,error,
      delivered_stage_id AS deliveredStageId,published_artifact_ids_json,created_at AS createdAt,delivered_at AS deliveredAt
      FROM peer_messages WHERE run_id=? ORDER BY created_at,rowid`).all(runId)
      .map(row => PeerMessage.parse({ ...row, artifactIds: this.artifactIds(String(row.id)),
        publishedArtifactIds: JSON.parse(String(row.published_artifact_ids_json)) }))
  }

  list(binding: PeerBinding) {
    this.requireBinding(binding)
    if (this.binding(binding.conversationId)?.stepRunId !== binding.stepRunId)
      throw new Rejection('peer-step-not-active')
    return this.db
      .prepare(
        `SELECT s.peer_id AS peerId,s.step_key AS stepKey,s.lane_key AS laneKey,s.host_node_id AS hostNodeId,
      s.status,s.peer_state AS peerState FROM step_runs s WHERE s.run_id=? AND ${latestAttempt}
      AND s.peer_id IS NOT NULL AND s.peer_state IS NOT 'done' AND s.status NOT IN ${terminalStatus} ORDER BY s.rowid`
      )
      .all(binding.runId)
      .map((row) => PeerMember.parse(row))
  }

  private existing(request: Send, signature: string) {
    const row = this.db
      .prepare('SELECT * FROM peer_messages WHERE from_step_run_id=? AND idempotency_key=?')
      .get(request.stepRunId, request.idempotencyKey)
    if (!row) return null
    const previous = Message.parse(row)
    if (previous.request_fingerprint !== signature) throw new Rejection('peer-idempotency-conflict')
    return this.receipt(previous)
  }

  private active(binding: PeerBinding) {
    if (!this.db.prepare(`SELECT 1 FROM step_runs s WHERE id=? AND ${activeStep}`).get(binding.stepRunId)) {
      throw new Rejection('peer-step-not-active')
    }
  }

  private recipient(request: Send) {
    const found = this.db
      .prepare(
        `SELECT s.id FROM step_runs s WHERE run_id=? AND peer_id=?
      AND s.status NOT IN ${terminalStatus} AND s.peer_state IS NOT 'done' AND ${latestAttempt}`
      )
      .get(request.runId, request.toPeer)
    if (!found) throw new Rejection('peer-recipient-not-active')
    return String(found.id)
  }

  private receipt(message: Message) {
    return PeerReceipt.parse({
      messageId: message.id,
      hopNumber: message.hop_number,
      artifactIds: this.artifactIds(message.id),
      publishedArtifactIds: JSON.parse(message.published_artifact_ids_json),
      status: message.status
    })
  }

  private artifactIds(messageId: string) {
    return this.db
      .prepare('SELECT artifact_id FROM peer_message_artifacts WHERE message_id=? ORDER BY rowid')
      .all(messageId)
      .map((row) => String(row.artifact_id))
  }

  private message(id: string): Message {
    return Message.parse(this.db.prepare('SELECT * FROM peer_messages WHERE id=?').get(id))
  }

  async send(request: Send) {
    const signature = fingerprint(request)
    const preflight = () => {
      const scope = this.requireBinding(request)
      const previous = this.existing(request, signature)
      if (previous) return { previous }
      this.active(request)
      const target = this.recipient(request)
      if (request.outputs.length + new Set(request.artifactIds).size > 16)
        throw new Rejection('peer-too-many-artifacts')
      for (const id of request.artifactIds) {
        const asset = this.db
          .prepare('SELECT 1 FROM artifacts WHERE id=? AND space_id=? AND (run_id=? OR matter_id=?)')
          .get(id, scope.spaceId, request.runId, scope.matterId)
        if (!asset) throw new Rejection('peer-artifact-out-of-scope')
      }
      return { scope, target }
    }
    // Check replays before opening an original path, which may have since disappeared.
    const first = this.outbox.transaction(preflight)
    if (first.previous) return first.previous
    const published: Published[] = []
    if (request.outputs.length) {
      const chat = this.chats.get(request.conversationId)
      const roots = [chat.workspacePath, ...chat.projectPaths]
      for (const output of request.outputs) {
        const bytes = await readAuthorizedFile(output.path, roots)
        const digest = sha256(bytes)
        published.push({ ...output, digest, uriOrPath: await snapshot(this.snapshotRoot, bytes, digest) })
      }
    }
    const result = this.outbox.transaction(() => {
      const checked = preflight()
      if (checked.previous) return checked.previous
      const { scope, target } = checked
      const hop = this.db
        .prepare('UPDATE work_runs SET hops_used=hops_used+1 WHERE id=? AND hops_used<max_hops RETURNING hops_used')
        .get(request.runId)
      if (!hop) throw new Rejection('peer-hop-limit-reached')
      const publishedIds = published.map((output) => {
        const previous = this.db
          .prepare(
            'SELECT kind,revision FROM artifacts WHERE step_run_id=? AND output_name=? ORDER BY revision DESC LIMIT 1'
          )
          .get(request.stepRunId, output.outputName)
        if (previous && previous.kind !== output.kind) throw new Rejection('artifact-output-kind-mismatch')
        const id = randomUUID()
        this.db
          .prepare(
            `INSERT INTO artifacts(id,space_id,matter_id,run_id,step_run_id,output_name,revision,kind,title,uri_or_path,digest,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            id,
            scope.spaceId,
            scope.matterId,
            request.runId,
            request.stepRunId,
            output.outputName,
            Number(previous?.revision ?? 0) + 1,
            output.kind,
            output.title,
            output.uriOrPath,
            output.digest,
            Date.now()
          )
        return id
      })
      const id = randomUUID()
      this.db
        .prepare(
          `INSERT INTO peer_messages(id,run_id,space_id,from_step_run_id,from_peer,to_step_run_id,to_peer,hop_number,
        idempotency_key,request_fingerprint,published_artifact_ids_json,body,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          request.runId,
          scope.spaceId,
          request.stepRunId,
          request.peerId,
          target,
          request.toPeer,
          Number(hop.hops_used),
          request.idempotencyKey,
          signature,
          JSON.stringify(publishedIds),
          request.body,
          Date.now()
        )
      for (const artifact of new Set([...request.artifactIds, ...publishedIds])) {
        this.db
          .prepare('INSERT INTO peer_message_artifacts(message_id,space_id,artifact_id) VALUES(?,?,?)')
          .run(id, scope.spaceId, artifact)
      }
      this.enqueue(id, target)
      return this.receipt(this.message(id))
    })
    this.notifyDeliveries()
    this.changed(request.runId)
    return result
  }

  done(request: RpcParsedParams<'peer.done'>) {
    this.outbox.transaction(() => {
      this.requireBinding(request)
      this.active(request)
      const pending = this.db
        .prepare(
          `SELECT * FROM peer_messages WHERE run_id=? AND to_step_run_id=?
        AND status IN ('queued','delivering','uncertain') ORDER BY created_at,rowid`
        )
        .all(request.runId, request.stepRunId)
        .map((row) => Message.parse(row))
      if (pending.some((m) => m.status !== 'queued')) throw new Rejection('peer-delivery-in-flight')
      if (!request.discardPending && pending.length)
        throw new Rejection(
          'peer-has-pending-messages',
          `peer-has-pending-messages (${pending.map((m) => m.id).join(', ')})`
        )
      for (const m of pending) {
        this.db.prepare("UPDATE peer_messages SET status='rejected' WHERE id=? AND status='queued'").run(m.id)
        if (
          !this.db
            .prepare(
              `SELECT 1 FROM step_runs s WHERE id=? AND ${latestAttempt} AND s.status NOT IN ${terminalStatus}
          AND s.peer_state IS NOT 'done'`
            )
            .get(m.from_step_run_id)
        )
          continue
        const id = randomUUID()
        this.db
          .prepare(
            `INSERT INTO peer_messages(id,run_id,space_id,from_step_run_id,from_peer,to_step_run_id,to_peer,hop_number,
          idempotency_key,request_fingerprint,body,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            id,
            m.run_id,
            m.space_id,
            request.stepRunId,
            'system',
            m.from_step_run_id,
            m.from_peer,
            m.hop_number,
            `bounce:${id}`,
            m.request_fingerprint,
            JSON.stringify({ rejectedMessageId: m.id, by: request.peerId }),
            Date.now()
          )
        this.enqueue(id, m.from_step_run_id)
      }
      const updated = this.db
        .prepare(
          `UPDATE step_runs AS s SET peer_state='done',status='succeeded',output_summary=?,ended_at=?
        WHERE s.id=? AND ${activeStep} RETURNING id`
        )
        .get(request.summary, Date.now(), request.stepRunId)
      if (!updated) throw new Rejection('peer-step-not-active')
      recomputeStepAndRunState(this.db, request.runId, request.stepRunId)
    })
    this.notifyDeliveries()
    this.changed(request.runId)
    return { ok: true as const }
  }

  private enqueue(messageId: string, stepId: string) {
    this.outbox.enqueue({ laneKey: `peer:${stepId}`, type: 'peer.deliver', payload: { messageId } })
  }

  private notifyDeliveries() {
    for (const lane of this.outbox.pendingLanes()) {
      if (lane.startsWith('peer:')) this.worker.notify(lane)
    }
  }

  sweep() {
    this.outbox.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT m.id,m.to_step_run_id FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id
        JOIN work_runs w ON w.id=m.run_id WHERE m.status='queued' AND ${wakeablePeer} AND w.status IN ${executableRun}
        AND m.id=(SELECT q.id FROM peer_messages q WHERE q.to_step_run_id=s.id AND q.status='queued' ORDER BY q.created_at,q.rowid LIMIT 1)
        AND NOT EXISTS(SELECT 1 FROM peer_messages busy WHERE busy.to_step_run_id=s.id AND busy.status IN ('delivering','uncertain'))
        AND NOT EXISTS(SELECT 1 FROM outbox_effects e WHERE e.lane_key='peer:' || s.id AND e.status IN ('pending','running')
          AND json_extract(e.payload,'$.messageId')=m.id)`
        )
        .all()
      for (const row of rows) this.enqueue(String(row.id), String(row.to_step_run_id))
    })
    this.notifyDeliveries()
  }

  private claim(m: Message, stageId: string | null) {
    return this.db
      .prepare(
        `UPDATE peer_messages SET status='delivering',delivered_stage_id=? WHERE id=?
      AND id=(SELECT q.id FROM peer_messages q WHERE q.to_step_run_id=? AND q.status='queued' ORDER BY q.created_at,q.rowid LIMIT 1)
      AND status='queued' AND NOT EXISTS(SELECT 1 FROM peer_messages other WHERE other.to_step_run_id=?
        AND other.status IN ('uncertain','delivering')) AND NOT EXISTS(SELECT 1 FROM domain_events WHERE stream_id=? AND type='peer.out')
      AND EXISTS(SELECT 1 FROM step_runs s JOIN work_runs w ON w.id=s.run_id WHERE s.id=? AND w.status IN ${executableRun}
        AND ${wakeablePeer}) RETURNING id`
      )
      .get(stageId, m.id, m.to_step_run_id, m.to_step_run_id, m.id, m.to_step_run_id)
  }

  private gate(m: Message, stage: ChatStage): boolean {
    const valid = this.db
      .prepare(
        `SELECT 1 FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id JOIN work_runs w ON w.id=m.run_id
      WHERE m.id=? AND m.status='delivering' AND s.conversation_id=? AND w.status IN ${executableRun} AND ${wakeablePeer}
      AND NOT EXISTS(SELECT 1 FROM domain_events e WHERE e.stream_id=m.id AND e.type='peer.out')`
      )
      .get(m.id, stage.conversationId)
    if (
      !valid ||
      this.chats.stages(stage.conversationId).at(-1)?.id !== stage.stageId ||
      !stepPrerequisitesReady(this.db, m.to_step_run_id)
    ) {
      this.unclaim(m)
      return false
    }
    return true
  }

  private unclaim(m: Message) {
    this.db
      .prepare(
        `UPDATE peer_messages SET status='queued',delivered_stage_id=NULL WHERE id=? AND status='delivering'
      AND NOT EXISTS(SELECT 1 FROM domain_events WHERE stream_id=? AND type='peer.out')`
      )
      .run(m.id, m.id)
    recomputeStepAndRunState(this.db, m.run_id, m.to_step_run_id)
  }

  private beforeWrite(m: Message): PeerWriteGate {
    return (stage, write) => {
      const ready = this.outbox.transaction(() => {
        if (!this.gate(m, stage)) return false
        this.db.prepare('UPDATE peer_messages SET delivered_stage_id=? WHERE id=?').run(stage.stageId, m.id)
        return true
      })
      if (!ready) return
      return this.outbox.transaction(() => {
        if (!this.gate(m, stage)) return
        if (this.log(m, stage.conversationId, stage.stageId).out) {
          this.uncertain(m)
          return
        }
        const sent = write()
        this.outbox.recordEvent(m.id, 'peer.out', { stageId: stage.stageId, conversationId: stage.conversationId })
        return sent
      })
    }
  }

  private async deliver(id: string) {
    const m = this.message(id)
    if (m.status !== 'queued') return
    const target = this.db.prepare('SELECT conversation_id FROM step_runs WHERE id=?').get(m.to_step_run_id)
    if (typeof target?.conversation_id !== 'string') return
    const chat = target.conversation_id
    const stageId = this.chats.stages(chat).at(-1)?.id ?? null
    if (!this.outbox.transaction(() => this.claim(m, stageId))) return
    try {
      const artifacts = this.artifactIds(id).map((id) => {
        const { outputName, kind, uriOrPath, digest, revision } = readArtifact(this.db, id)
        return { id, outputName, kind, uriOrPath, digest, revision }
      })
      await this.chats.sendPeer(
        chat,
        JSON.stringify({ fromPeer: m.from_peer, body: m.body, artifacts }),
        `peer:${id}`,
        this.beforeWrite(m)
      )
    } catch (error) {
      this.outbox.transaction(() => {
        const actual = this.message(id)
        if (actual.status !== 'delivering') return
        if (actual.delivered_stage_id && this.log(m, chat, actual.delivered_stage_id).out) this.uncertain(actual)
        else this.unclaim(actual)
      })
      if (!(error instanceof Rejection && error.reason === 'peer-chat-not-idle')) throw error
    }
  }

  private log(m: Message, conversationId: string, stageId: string) {
    const records = ChatLog.of(this.sessionsRoot, conversationId, stageId).read(true).records
    const ref = `peer:${m.id}`
    const outIndex = records.findIndex((record) => record.dir === 'out' && record.ref === ref)
    const turn =
      outIndex < 0
        ? undefined
        : records.slice(outIndex + 1).findLast((record) => record.peerTurn?.ref === ref)?.peerTurn
    return { out: outIndex >= 0, turn }
  }

  private uncertain(m: Message) {
    this.db.prepare("UPDATE peer_messages SET status='uncertain' WHERE id=? AND status='delivering'").run(m.id)
    recomputeStepAndRunState(this.db, m.run_id, m.to_step_run_id)
  }

  private tracks(conversationId: string, ref: string): boolean {
    const binding = this.binding(conversationId)
    if (!binding) return false
    if (ref === binding.stepRunId) return true
    if (!ref.startsWith('schedule:')) return false
    const schedule = this.db
      .prepare(
        `SELECT coalesce(json_extract(target,'$.resumes.itemId'),json_extract(target,'$.itemId')) AS item
      FROM scheduled_runs WHERE id=? AND json_extract(target,'$.conversationId')=?
      AND (json_extract(target,'$.kind')='resume' OR json_type(target,'$.resumes')='object')`
      )
      .get(ref.slice(9), conversationId)
    if (schedule?.item === 'limit:' + binding.stepRunId) return true
    if (typeof schedule?.item !== 'string' || !schedule.item.startsWith('limit:peer:')) return false
    return Boolean(
      this.db
        .prepare('SELECT id FROM peer_messages WHERE id=? AND to_step_run_id=?')
        .get(schedule.item.slice(11), binding.stepRunId)
    )
  }

  private observeTurn(
    stage: Pick<ChatStage, 'conversationId' | 'stageId'>,
    ref: string,
    settled: boolean,
    failed: boolean
  ) {
    const peer = ref.startsWith('peer:')
    const binding = peer ? null : this.binding(stage.conversationId)
    if (
      !peer &&
      (!binding ||
        !this.tracks(stage.conversationId, ref) ||
        !settled ||
        this.chats.stages(stage.conversationId).at(-1)?.id !== stage.stageId)
    )
      return
    this.outbox.transaction(() => {
      const m = peer
        ? this.db
            .prepare(
              `SELECT m.* FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id
        WHERE m.id=? AND m.delivered_stage_id=? AND s.conversation_id=? AND m.status IN ('delivering','uncertain','delivered')`
            )
            .get(ref.slice(5), stage.stageId, stage.conversationId)
        : null
      if (peer && (!m || !this.log(Message.parse(m), stage.conversationId, stage.stageId).out)) return
      const stepRunId = m ? String(m.to_step_run_id) : binding?.stepRunId
      const runId = m ? String(m.run_id) : binding?.runId
      if (!stepRunId || !runId) return
      if (m)
        this.db
          .prepare("UPDATE peer_messages SET status='delivered',delivered_at=COALESCE(delivered_at,?) WHERE id=?")
          .run(Date.now(), String(m.id))
      // A replayed old receipt remains evidence for that message alone.
      const newer =
        m &&
        this.db
          .prepare(
            `SELECT 1 FROM peer_messages WHERE to_step_run_id=? AND status IN ('delivering','delivered','uncertain')
        AND rowid>(SELECT rowid FROM peer_messages WHERE id=?)`
          )
          .get(stepRunId, String(m.id))
      if (!newer) {
        const active = this.db
          .prepare(
            `UPDATE step_runs AS s SET peer_state=?
          WHERE s.id=? AND s.status NOT IN ${terminalStatus} AND s.peer_state IS NOT 'done' AND ${latestAttempt}
          AND EXISTS(SELECT 1 FROM work_runs w WHERE w.id=s.run_id AND w.status NOT IN ${terminalStatus}) RETURNING id`
          )
          .get(settled && !failed ? 'idle' : 'active', stepRunId)
        if (failed && active) {
          if (this.failedAttempt) this.failedAttempt(stepRunId, 'agent-turn-failed')
          else
            this.db
              .prepare("UPDATE step_runs SET status='failed',error='agent-turn-failed',ended_at=? WHERE id=?")
              .run(Date.now(), stepRunId)
        }
      }
      recomputeStepAndRunState(this.db, runId, stepRunId)
    })
    const targetRun = peer
      ? this.db.prepare('SELECT run_id FROM peer_messages WHERE id=?').get(ref.slice(5))?.run_id
      : binding?.runId
    if (typeof targetRun === 'string') this.changed(targetRun)
    this.sweep()
  }

  private stageExited(stage: Pick<ChatStage, 'conversationId' | 'stageId'>) {
    this.recoverStage(stage)
    const received = this.db
      .prepare(
        `SELECT m.* FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id
      WHERE s.conversation_id=? AND m.delivered_stage_id=? AND m.status='delivered' AND s.peer_state='active'
      AND s.status NOT IN ${terminalStatus} AND ${latestAttempt} ORDER BY m.delivered_at DESC,m.rowid DESC LIMIT 1`
      )
      .get(stage.conversationId, stage.stageId)
    if (!received || !this.failedAttempt) return
    const message = Message.parse(received)
    const turn = this.log(message, stage.conversationId, stage.stageId).turn
    if (turn && !turn.settled && !turn.quota)
      this.failedAttempt(message.to_step_run_id, 'session-exited-during-peer-turn')
  }

  private recoverStage(stage?: Pick<ChatStage, 'conversationId' | 'stageId'>) {
    const where = stage ? ' AND s.conversation_id=? AND m.delivered_stage_id=?' : ''
    const rows = this.db
      .prepare(
        `SELECT m.*,s.conversation_id FROM peer_messages m JOIN step_runs s ON s.id=m.to_step_run_id
      WHERE m.status IN ('delivering','uncertain')${where}`
      )
      .all(...(stage ? [stage.conversationId, stage.stageId] : []))
    for (const row of rows) {
      const m = Message.parse(row)
      const conversationId = String(row.conversation_id)
      const stageId = m.delivered_stage_id
      const turn = stageId && this.log(m, conversationId, stageId).turn
      if (stageId && turn) this.observeTurn({ conversationId, stageId }, turn.ref, turn.settled, turn.failed)
      else {
        this.outbox.transaction(() => this.uncertain(m))
        this.changed(m.run_id)
      }
    }
  }

  recover() {
    this.recoverStage()
    const active = this.db
      .prepare(
        `SELECT s.id,s.conversation_id FROM step_runs s JOIN work_runs w ON w.id=s.run_id
      WHERE s.peer_id IS NOT NULL AND s.peer_state='active' AND s.conversation_id IS NOT NULL
      AND s.status NOT IN ${terminalStatus} AND w.status NOT IN ${terminalStatus} AND ${latestAttempt}`
      )
      .all()
    for (const step of active) {
      const conversationId = String(step.conversation_id)
      const stage = this.chats.stages(conversationId).at(-1)
      if (!stage) continue
      const { records } = ChatLog.of(this.sessionsRoot, conversationId, stage.id).read(true)
      const index = records.findLastIndex((r) => r.dir === 'out' && r.ref !== undefined)
      const outgoing = records[index]
      if (outgoing?.dir !== 'out') continue
      const turn = records.slice(index + 1).findLast((r) => r.peerTurn?.ref === outgoing.ref)?.peerTurn
      if (turn?.settled) this.observeTurn({ conversationId, stageId: stage.id }, turn.ref, true, turn.failed)
    }
    this.sweep()
  }
}
