import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { openSharedDatabase, runInTransaction } from './sqlite-transaction'

export const OutboxStatus = z.enum(['pending', 'running', 'done', 'failed'])
export type OutboxStatus = z.infer<typeof OutboxStatus>

export const OutboxEffect = z.object({
  id: z.string(),
  laneKey: z.string(),
  type: z.string(),
  payload: z.string(),
  status: OutboxStatus,
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  processBound: z.boolean(),
  lastError: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  finishedAt: z.number().nullable()
})
export type OutboxEffect = z.infer<typeof OutboxEffect>

export const DomainEventRecord = z.object({
  seq: z.number().int().positive(),
  streamId: z.string(),
  type: z.string(),
  payload: z.string(),
  createdAt: z.number()
})
export type DomainEventRecord = z.infer<typeof DomainEventRecord>

const EFFECT_SELECT = `SELECT id, lane_key AS laneKey, type, payload, status, attempts,
  max_attempts AS maxAttempts, process_bound AS processBound, last_error AS lastError,
  created_at AS createdAt, updated_at AS updatedAt, finished_at AS finishedAt FROM outbox_effects`

const EVENT_SELECT = `SELECT seq, stream_id AS streamId, type, payload, created_at AS createdAt FROM domain_events`

function parseEffect(row: Record<string, unknown>): OutboxEffect {
  return OutboxEffect.parse({ ...row, processBound: Boolean(row.processBound) })
}

export class OutboxStore {
  private readonly db: DatabaseSync
  private readonly ownsDb: boolean

  constructor(fileOrDb: string | DatabaseSync, private readonly now: () => number = Date.now) {
    if (typeof fileOrDb === 'string') {
      this.db = openSharedDatabase(fileOrDb)
      this.ownsDb = true
    } else {
      this.db = fileOrDb
      this.ownsDb = false
    }
  }

  close(): void {
    if (this.ownsDb) this.db.close()
  }

  database(): DatabaseSync {
    return this.db
  }

  transaction<T>(fn: () => T): T {
    return runInTransaction(this.db, fn)
  }

  recordEvent(streamId: string, type: string, payload: unknown): DomainEventRecord {
    const createdAt = this.now()
    const serialized = JSON.stringify(payload)
    const info = this.db
      .prepare('INSERT INTO domain_events (stream_id, type, payload, created_at) VALUES (?, ?, ?, ?)')
      .run(streamId, type, serialized, createdAt)
    return {
      seq: Number(info.lastInsertRowid),
      streamId,
      type,
      payload: serialized,
      createdAt
    }
  }

  listEvents(streamId: string): DomainEventRecord[] {
    return this.db
      .prepare(`${EVENT_SELECT} WHERE stream_id = ? ORDER BY seq ASC`)
      .all(streamId)
      .map((row) => DomainEventRecord.parse(row))
  }

  enqueue(input: {
    laneKey: string
    type: string
    payload: unknown
    maxAttempts?: number
    processBound?: boolean
  }): OutboxEffect {
    const now = this.now()
    const effect: OutboxEffect = {
      id: randomUUID(),
      laneKey: input.laneKey,
      type: input.type,
      payload: JSON.stringify(input.payload),
      status: 'pending',
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      processBound: input.processBound ?? false,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null
    }
    this.db
      .prepare(`INSERT INTO outbox_effects
        (id, lane_key, type, payload, status, attempts, max_attempts, process_bound, last_error, created_at, updated_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        effect.id,
        effect.laneKey,
        effect.type,
        effect.payload,
        effect.status,
        effect.attempts,
        effect.maxAttempts,
        effect.processBound ? 1 : 0,
        effect.lastError,
        effect.createdAt,
        effect.updatedAt,
        effect.finishedAt
      )
    return effect
  }

  get(id: string): OutboxEffect | null {
    const row = this.db.prepare(`${EFFECT_SELECT} WHERE id = ?`).get(id)
    return row ? parseEffect(row) : null
  }

  listEffects(status?: OutboxStatus): OutboxEffect[] {
    const rows = status
      ? this.db.prepare(`${EFFECT_SELECT} WHERE status = ? ORDER BY created_at ASC, rowid ASC`).all(status)
      : this.db.prepare(`${EFFECT_SELECT} ORDER BY created_at ASC, rowid ASC`).all()
    return rows.map((row) => parseEffect(row))
  }

  pendingLanes(): string[] {
    return this.db
      .prepare("SELECT DISTINCT lane_key AS laneKey FROM outbox_effects WHERE status = 'pending' ORDER BY created_at ASC")
      .all()
      .map((row) => String(row.laneKey))
  }

  nextPendingForLane(laneKey: string): OutboxEffect | null {
    const row = this.db
      .prepare(`${EFFECT_SELECT} WHERE lane_key = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC LIMIT 1`)
      .get(laneKey)
    return row ? parseEffect(row) : null
  }

  claim(id: string): OutboxEffect | null {
    const now = this.now()
    const result = this.db
      .prepare("UPDATE outbox_effects SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(now, id)
    if (result.changes === 0) return null
    return this.get(id)
  }

  complete(id: string): void {
    const now = this.now()
    this.db
      .prepare("UPDATE outbox_effects SET status = 'done', last_error = NULL, updated_at = ?, finished_at = ? WHERE id = ?")
      .run(now, now, id)
  }

  fail(id: string, error: string, retryable = true): OutboxEffect | null {
    const current = this.get(id)
    if (!current) return null
    const now = this.now()
    const nextStatus: OutboxStatus = retryable && current.attempts < current.maxAttempts ? 'pending' : 'failed'
    const finishedAt = nextStatus === 'failed' ? now : null
    this.db
      .prepare('UPDATE outbox_effects SET status = ?, last_error = ?, updated_at = ?, finished_at = ? WHERE id = ?')
      .run(nextStatus, error, now, finishedAt, id)
    return this.get(id)
  }

  // Effects left in `running` from a crashed core process cannot stay stuck: process-bound
  // effects are retired to `failed`, while idempotent effects are returned to `pending`.
  recoverOnStartup(): { retired: number; requeued: number } {
    return this.transaction(() => {
      const now = this.now()
      const running = this.listEffects('running')
      let retired = 0
      let requeued = 0
      for (const effect of running) {
        if (effect.processBound) {
          this.db
            .prepare("UPDATE outbox_effects SET status = 'failed', last_error = 'interrupted-by-restart', updated_at = ?, finished_at = ? WHERE id = ?")
            .run(now, now, effect.id)
          this.recordEvent(effect.laneKey, 'outbox.retired', { effectId: effect.id, type: effect.type })
          retired += 1
        } else {
          this.db
            .prepare("UPDATE outbox_effects SET status = 'pending', updated_at = ? WHERE id = ?")
            .run(now, effect.id)
          requeued += 1
        }
      }
      return { retired, requeued }
    })
  }
}
