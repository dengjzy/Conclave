import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { NodeRunResult } from '@conclave/protocol'
import { z } from 'zod'
import { transcribeSpeech, validateWav } from './speech-transcriber'

export class CapabilityNodeError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message) }
}

const runId = z.string().uuid()
const interrupted = JSON.stringify({ status: 'failed', error: 'Transcription was interrupted when the node stopped' })
const running = JSON.stringify({ status: 'running' })

export class CapabilityNode {
  private readonly db: DatabaseSync
  private readonly active = new Set<AbortController>()
  private closed = false

  constructor(directory: string, private readonly transcribe = transcribeSpeech) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path.join(directory, 'transcriptions.db'))
    try {
      // One executor owns a spool directory. Acquiring its exclusive lock makes recovery safe.
      this.db.exec(`
        PRAGMA locking_mode = EXCLUSIVE;
        BEGIN EXCLUSIVE;
        CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);
        COMMIT;
      `)
      this.db.prepare('UPDATE runs SET result = ? WHERE result = ?').run(interrupted, running)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  async submit(id: string, audioBase64: string): Promise<NodeRunResult> {
    this.validateId(id)
    let audio: Buffer
    try { audio = validateWav(audioBase64) }
    catch (error) { throw new CapabilityNodeError(400, error instanceof Error ? error.message : 'Invalid WAV') }
    const digest = createHash('sha256').update(audio).digest('hex')
    const existing = this.db.prepare('SELECT digest, result FROM runs WHERE id = ?').get(id)
    if (existing) {
      if (existing.digest !== digest) throw new CapabilityNodeError(409, 'This run ID already belongs to another recording')
      return NodeRunResult.parse(JSON.parse(String(existing.result)))
    }
    if (this.active.size >= 4) throw new CapabilityNodeError(503, 'All transcription slots are busy')
    this.db.prepare('INSERT INTO runs (id, digest, result) VALUES (?, ?, ?)').run(id, digest, running)
    const controller = new AbortController()
    this.active.add(controller)
    void this.execute(id, audio, controller).catch((error: unknown) => console.error('[capability-node] saving transcription failed', error))
    return { status: 'running' }
  }

  async get(id: string): Promise<NodeRunResult> {
    this.validateId(id)
    const row = this.db.prepare('SELECT result FROM runs WHERE id = ?').get(id)
    if (!row) throw new CapabilityNodeError(404, 'Unknown transcription run')
    return NodeRunResult.parse(JSON.parse(String(row.result)))
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const controller of this.active) controller.abort()
    this.db.prepare('UPDATE runs SET result = ? WHERE result = ?').run(interrupted, running)
    this.db.close()
  }

  private validateId(id: string): void {
    if (this.closed) throw new CapabilityNodeError(503, 'Node is closed')
    if (!runId.safeParse(id).success) throw new CapabilityNodeError(400, 'Invalid run ID')
  }

  private async execute(id: string, audio: Buffer, controller: AbortController): Promise<void> {
    let result: NodeRunResult
    try {
      result = NodeRunResult.parse({ status: 'succeeded', segments: await this.transcribe(audio, controller.signal) })
    } catch (error) {
      result = { status: 'failed', error: (error instanceof Error ? error.message : '').slice(0, 2000) || 'Transcription failed' }
    } finally {
      this.active.delete(controller)
    }
    if (!this.closed) this.db.prepare('UPDATE runs SET result = ? WHERE id = ?').run(JSON.stringify(result), id)
  }
}
