import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { TurnCheckpoint } from '@conclave/protocol'
import { Rejection } from './rejection'

const SELECT = `SELECT id, conversation_id AS conversationId, stage_id AS stageId,
  turn_item_id AS turnItemId, repo_path AS repoPath, ref, commit_sha AS "commit",
  previous_ref AS previousRef, created_at AS createdAt FROM chat_checkpoints`

export class CheckpointStore {
  private readonly db: DatabaseSync
  private readonly ownsDb: boolean

  constructor(fileOrDb: string | DatabaseSync, private readonly now: () => number = Date.now) {
    if (typeof fileOrDb === 'string') {
      this.db = new DatabaseSync(fileOrDb)
      this.db.exec('PRAGMA journal_mode = WAL')
      this.ownsDb = true
    } else {
      this.db = fileOrDb
      this.ownsDb = false
    }
  }

  close(): void {
    if (this.ownsDb) this.db.close()
  }

  list(conversationId: string): TurnCheckpoint[] {
    return this.db
      .prepare(`${SELECT} WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC`)
      .all(conversationId)
      .map((row) => TurnCheckpoint.parse(row))
  }

  get(id: string): TurnCheckpoint {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id)
    if (!row) throw new Rejection('checkpoint-not-found')
    return TurnCheckpoint.parse(row)
  }

  latest(conversationId: string): TurnCheckpoint | null {
    const row = this.db
      .prepare(`${SELECT} WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(conversationId)
    return row ? TurnCheckpoint.parse(row) : null
  }

  byTurn(conversationId: string, stageId: string, turnItemId: string): TurnCheckpoint | null {
    const row = this.db
      .prepare(`${SELECT} WHERE conversation_id = ? AND stage_id = ? AND turn_item_id = ?`)
      .get(conversationId, stageId, turnItemId)
    return row ? TurnCheckpoint.parse(row) : null
  }

  record(input: {
    conversationId: string
    stageId: string
    turnItemId: string
    repoPath: string
    ref: string
    commit: string
    previousRef: string | null
  }): TurnCheckpoint {
    const existing = this.byTurn(input.conversationId, input.stageId, input.turnItemId)
    if (existing) return existing
    const created: TurnCheckpoint = {
      id: randomUUID(),
      conversationId: input.conversationId,
      stageId: input.stageId,
      turnItemId: input.turnItemId,
      repoPath: input.repoPath,
      ref: input.ref,
      commit: input.commit,
      previousRef: input.previousRef,
      createdAt: this.now()
    }
    this.db
      .prepare(`INSERT INTO chat_checkpoints
        (id, conversation_id, stage_id, turn_item_id, repo_path, ref, commit_sha, previous_ref, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        created.id,
        created.conversationId,
        created.stageId,
        created.turnItemId,
        created.repoPath,
        created.ref,
        created.commit,
        created.previousRef,
        created.createdAt
      )
    return created
  }

  removeForConversation(conversationId: string): TurnCheckpoint[] {
    const rows = this.list(conversationId)
    this.db.prepare('DELETE FROM chat_checkpoints WHERE conversation_id = ?').run(conversationId)
    return rows
  }
}
