import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { CapabilityRun, NodeRunResult, spaceIdOf, type RpcParsedParams } from '@conclave/protocol'
import { CapabilityNode, CapabilityNodeError } from './capability-node'
import { contactCapabilityNode, type RemoteNode } from './capability-runs-remote'
import { Rejection } from './rejection'
import { validateWav } from './speech-transcriber'
import type { TaskStore } from './task-store'
import type { WorkbenchStore } from './workbench-store'

const LOCAL = { id: 'local', label: '本机' }
const SUMMARY = `id, task_id AS taskId, action_id AS actionId, node_id AS nodeId, node_label AS nodeLabel,
  created_at AS createdAt, status, segments, error, reviewed_at AS reviewedAt`

function summary(row: Record<string, unknown>): CapabilityRun {
  return CapabilityRun.parse({
    ...row, segments: typeof row.segments === 'string' ? JSON.parse(row.segments) : undefined,
    error: row.error ?? undefined, reviewedAt: row.reviewedAt ?? undefined
  })
}

export class CapabilityRuns {
  private readonly db: DatabaseSync
  private readonly pending = new Map<string, Promise<void>>()
  private readonly stop = new AbortController()
  private local?: CapabilityNode
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private readonly tasks: TaskStore,
    private readonly workbenches: WorkbenchStore,
    private readonly openLocal: () => CapabilityNode,
    private readonly nodes: readonly RemoteNode[] | null
  ) {
    this.db = tasks.database()
  }

  private space(taskId: string) {
    const task = this.tasks.get(taskId)
    if (!task) throw new Rejection('task-not-found')
    return this.workbenches.requireSpace(spaceIdOf(task))
  }

  list(taskId: string) {
    const space = this.space(taskId)
    const nodes = (this.nodes ?? []).filter((node) => node.spaces.includes(space.id)).map(({ id, label }) => ({ id, label }))
    const runs = this.db.prepare(`SELECT ${SUMMARY} FROM capability_runs WHERE task_id = ? ORDER BY created_at DESC, rowid DESC`).all(taskId).map(summary)
    return { nodes: [LOCAL, ...nodes], runs }
  }

  start({ taskId, actionId, nodeId, audioBase64, requestId }: RpcParsedParams<'capabilities.start'>): CapabilityRun {
    const space = this.space(taskId)
    let audioHash: string
    try {
      audioHash = createHash('sha256').update(validateWav(audioBase64)).digest('hex')
    } catch {
      throw new Rejection('invalid-capability-audio', 'Expected a valid WAV recording of at most 2 MiB')
    }

    const previous = this.db.prepare(`SELECT ${SUMMARY}, audio_hash FROM capability_runs WHERE request_id = ?`).get(requestId)
    if (previous) {
      if (previous.taskId !== taskId || previous.nodeId !== nodeId || previous.actionId !== actionId || previous.audio_hash !== audioHash) {
        throw new Rejection('capability-request-conflict')
      }
      return summary(previous)
    }
    const template = this.workbenches.templates().find((entry) => entry.templateId === space.templateId)
    if (!template?.capabilityActions?.some((action) => action.id === actionId && action.capability === 'audio.transcribe.v1')) {
      throw new Rejection('capability-action-unavailable')
    }
    const remote = this.nodes?.find((node) => node.id === nodeId && node.spaces.includes(space.id))
    if (nodeId !== LOCAL.id && !remote) throw new Rejection('capability-node-unavailable')
    const run: CapabilityRun = {
      id: randomUUID(), taskId, actionId, nodeId, nodeLabel: remote?.label ?? LOCAL.label, createdAt: Date.now(), status: 'queued'
    }
    this.db.prepare(`INSERT INTO capability_runs
      (id, task_id, request_id, action_id, node_id, node_label, node_url, audio_hash, audio_base64, status, created_at, next_poll_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(
      run.id, taskId, requestId, actionId, nodeId, run.nodeLabel, remote?.url ?? null, audioHash, audioBase64, run.status, run.createdAt
    )
    this.tick()
    return run
  }

  review(taskId: string, runId: string): CapabilityRun {
    this.space(taskId)
    const row = this.db.prepare(`UPDATE capability_runs SET reviewed_at = COALESCE(reviewed_at, ?)
      WHERE id = ? AND task_id = ? AND status = 'succeeded' RETURNING ${SUMMARY}`).get(Date.now(), runId, taskId)
    if (!row) throw new Rejection('capability-review-unavailable')
    return summary(row)
  }

  recover(): void {
    if (this.timer || this.stop.signal.aborted) return
    this.db.exec('UPDATE capability_runs SET next_poll_at = 0 WHERE next_poll_at IS NOT NULL')
    this.tick()
  }

  private tick(): void {
    if (this.stop.signal.aborted || this.pending.size >= 4) return
    const due = this.db.prepare('SELECT id, next_poll_at FROM capability_runs WHERE next_poll_at IS NOT NULL ORDER BY next_poll_at, created_at LIMIT 4').all()
    if (!due.length) {
      clearInterval(this.timer)
      this.timer = undefined
      return
    }
    this.timer ??= setInterval(() => this.tick(), 1000).unref()
    for (const { id, next_poll_at } of due) {
      if (Number(next_poll_at) > Date.now() || typeof id !== 'string' || this.pending.has(id) || this.pending.size >= 4) continue
      const refresh = this.refresh(id).catch((error: unknown) => {
        console.error('[conclave-core] could not persist capability run', id, error)
      }).finally(() => this.pending.delete(id))
      this.pending.set(id, refresh)
    }
  }

  private async refresh(id: string): Promise<void> {
    const row = this.db.prepare('SELECT task_id, node_id, node_url, status, audio_base64 FROM capability_runs WHERE id = ?').get(id)
    if (!row || typeof row.task_id !== 'string') return
    const audio = typeof row.audio_base64 === 'string' ? row.audio_base64 : null
    let result: NodeRunResult | { status: 'unreachable'; error: string }
    try {
      if (row.node_id === LOCAL.id) {
        const local = this.local ??= this.openLocal()
        try {
          result = await local.get(id)
        } catch (error) {
          if (!(error instanceof CapabilityNodeError) || error.statusCode !== 404) throw error
          if (!audio) throw new CapabilityNodeError(404, '本机缺少已接收的运行记录。')
          result = await local.submit(id, audio)
        }
      } else {
        // A reused node ID must never cause a queued recording to be uploaded to a different machine.
        const space = this.space(row.task_id)
        // Unreadable configuration does not establish that an administrator revoked this node.
        if (!this.nodes) throw new Error('Cannot read node configuration')
        const node = this.nodes.find((entry) => entry.id === row.node_id && entry.url === row.node_url && entry.spaces.includes(space.id))
        if (!node) throw new CapabilityNodeError(403, '原执行节点已移除、更换地址或不再对当前空间开放。')
        let snapshot = row.status === 'queued' ? null : await contactCapabilityNode(node, id, this.stop.signal)
        if (!snapshot) {
          // After the node acknowledged the run, only its persisted result can complete it.
          if (!audio) throw new CapabilityNodeError(404, '执行节点缺少已接收的运行记录。')
          if (!node.spaces.includes(this.space(row.task_id).id)) throw new CapabilityNodeError(403, '当前空间未获准使用该执行节点。')
          snapshot = await contactCapabilityNode(node, id, this.stop.signal, audio)
        }
        result = NodeRunResult.parse(snapshot)
      }
    } catch (error) {
      result = error instanceof CapabilityNodeError && error.statusCode < 500 && error.statusCode !== 408 && error.statusCode !== 429
        ? { status: 'failed', error: error.message }
        : { status: 'unreachable', error: '执行节点暂不可用，连接恢复后会自动重试。' }
    }
    if (this.stop.signal.aborted) return
    const finished = result.status === 'succeeded' || result.status === 'failed'
    const next = finished ? null : Date.now() + (result.status === 'unreachable' ? 5000 : 1000)
    this.db.prepare(`UPDATE capability_runs SET status = ?, segments = ?, error = ?, next_poll_at = ?,
      audio_base64 = CASE WHEN ? THEN NULL ELSE audio_base64 END WHERE id = ?`).run(
      result.status, result.status === 'succeeded' ? JSON.stringify(result.segments) : null,
      result.status === 'failed' || result.status === 'unreachable' ? result.error : null, next, Number(result.status !== 'unreachable'), id
    )
  }

  async close(): Promise<void> {
    this.stop.abort()
    clearInterval(this.timer)
    this.local?.close()
    await Promise.all(this.pending.values())
  }
}
