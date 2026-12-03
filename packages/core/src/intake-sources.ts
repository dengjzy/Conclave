import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SQLOutputValue } from 'node:sqlite'
import { fetch } from 'undici'
import { IntakeEvent, IntakeSource, type RpcParsedParams } from '@conclave/protocol'
import { z } from 'zod'
import type { WorkflowCatalog } from './workflow-catalog'
import { intakeEvents, readIntakeBody } from './intake-feed'
import { isDeliveryEcho } from './delivery-ledger'
import { Rejection } from './rejection'

export const INTAKE_SCHEMA = `CREATE TABLE IF NOT EXISTS intake_sources (
  id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  config TEXT NOT NULL, revision INTEGER NOT NULL, cursor TEXT, checked_at INTEGER, error TEXT, key_hash TEXT
);`
type Ingest = (event: z.infer<typeof IntakeEvent> & { sourceId: string; spaceId: string; triggerId?: string }) => unknown
const correlation = z.object({ correlationId: z.string().max(500).optional() })
const envelope = correlation.extend({ metadata: correlation.optional() })
const digest = (str: string) => createHash('sha256').update(str).digest()

function storedSource(row: Record<string, SQLOutputValue>) {
  return IntakeSource.parse({ ...JSON.parse(String(row.config)), id: row.id, revision: row.revision,
    cursor: row.cursor, checkedAt: row.checked_at, error: row.error })
}

export class IntakeSources {
  private readonly pending = new Map<string, Promise<IntakeSource>>()
  private timer?: NodeJS.Timeout
  private shutdown = new AbortController()

  constructor(private readonly catalog: WorkflowCatalog, private readonly ingest: Ingest) {}

  list(spaceId: string) {
    return this.catalog.db.prepare('SELECT * FROM intake_sources WHERE space_id=? ORDER BY id').all(spaceId).map(storedSource)
  }

  private get(spaceId: string, id: string) {
    const row = this.catalog.db.prepare('SELECT * FROM intake_sources WHERE space_id=? AND id=?').get(spaceId, id)
    if (!row) throw new Rejection('source-not-found')
    return storedSource(row)
  }

  save(input: RpcParsedParams<'intake.save'>) {
    this.catalog.requireSpace(input.spaceId)
    if (input.kind !== 'webhook' && !input.url) throw new Rejection('source-url-required')
    if (input.url && (new URL(input.url).username || new URL(input.url).password)) throw new Rejection('source-url-credentials')
    if (input.triggerId && !this.catalog.db.prepare('SELECT 1 FROM triggers WHERE id=? AND space_id=?').get(input.triggerId, input.spaceId)) {
      throw new Rejection('trigger-not-found')
    }
    const id = input.id ?? randomUUID()
    if (input.id) {
      const old = this.get(input.spaceId, id)
      if (old.revision !== input.revision) throw new Rejection('revision-conflict')
      const changed = old.kind !== input.kind || old.url !== input.url
      this.catalog.db.prepare(`UPDATE intake_sources SET config=?, revision=revision+1, checked_at=NULL, error=NULL,
        cursor=CASE WHEN ? THEN NULL ELSE cursor END, key_hash=CASE WHEN ? THEN NULL ELSE key_hash END WHERE id=?`)
        .run(JSON.stringify(input), Number(changed), Number(changed), id)
    } else {
      this.catalog.db.prepare('INSERT INTO intake_sources (id,space_id,config,revision) VALUES (?,?,?,1)').run(id, input.spaceId, JSON.stringify(input))
    }
    return this.get(input.spaceId, id)
  }

  remove(spaceId: string, id: string) {
    this.get(spaceId, id)
    this.catalog.db.prepare('DELETE FROM intake_sources WHERE id=? AND space_id=?').run(id, spaceId)
    return { ok: true as const }
  }

  webhookKey(spaceId: string, id: string) {
    if (this.get(spaceId, id).kind !== 'webhook') throw new Rejection('webhook-required')
    const key = randomBytes(32).toString('base64url')
    this.catalog.db.prepare('UPDATE intake_sources SET key_hash=? WHERE id=?').run(digest(key).toString('hex'), id)
    return { key }
  }

  private webhook(id: string, bearer: Buffer, res: ServerResponse, revision?: number) {
    const row = this.catalog.db.prepare('SELECT space_id,key_hash FROM intake_sources WHERE id=?').get(id)
    const key = row?.key_hash ? Buffer.from(String(row.key_hash), 'hex') : null
    if (!row || !key || key.length !== bearer.length || !timingSafeEqual(bearer, key)) {
      res.writeHead(401).end()
      return null
    }
    const source = this.get(String(row.space_id), id)
    if (!source.enabled || source.kind !== 'webhook' || revision !== undefined && source.revision !== revision) {
      res.writeHead(409).end()
      return null
    }
    return source
  }

  async receive(id: string, req: IncomingMessage, res: ServerResponse) {
    const bearer = digest(req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] ?? '')
    const initial = this.webhook(id, bearer, res)
    if (!initial) return
    try {
      // Raw delivery envelopes can carry 32 pinned materials in addition to their message.
      const body = await readIntakeBody(req, 8 * 1024 * 1024)
      const source = this.webhook(id, bearer, res, initial.revision)
      if (!source) return
      const known = (value?: string) => isDeliveryEcho(this.catalog.db, source.spaceId, value)
      const ignore = () => {
        this.catalog.db.prepare('UPDATE intake_sources SET checked_at=?,error=NULL WHERE id=?').run(Date.now(), id)
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ outcome: 'ignored_echo' }))
      }
      const header = req.headers['x-conclave-correlation-id']
      if (typeof header === 'string' && known(header)) return ignore()
      const payload: unknown = JSON.parse(body)
      const fields = envelope.safeParse(payload).data
      if (known(fields?.metadata?.correlationId) || known(fields?.correlationId)) return ignore()
      const event = IntakeEvent.parse(payload)
      const result = await this.ingest({ ...event, sourceId: id, spaceId: source.spaceId, triggerId: source.triggerId ?? undefined,
        correlationId: event.correlationId ?? fields?.metadata?.correlationId ?? (typeof header === 'string' ? header : undefined) })
      this.catalog.db.prepare('UPDATE intake_sources SET checked_at=?,cursor=?,error=NULL WHERE id=? AND revision=? AND key_hash=?')
        .run(Date.now(), event.eventId, id, source.revision, bearer.toString('hex'))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    } catch { res.writeHead(400).end('Invalid intake event') }
  }

  check(spaceId: string, id: string): Promise<IntakeSource> {
    const source = this.get(spaceId, id)
    const active = this.pending.get(id)
    if (active) return active
    const work = this.poll(source).finally(() => this.pending.delete(id))
    this.pending.set(id, work)
    return work
  }

  private async poll(source: IntakeSource) {
    let cursor = source.cursor
    let error: string | null = null
    try {
      if (!source.url || source.kind === 'webhook') throw new Error('Push sources receive events at their webhook endpoint')
      const response = await fetch(source.url, { redirect: 'error', signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(8000)]),
        headers: cursor?.startsWith('etag:') ? { 'If-None-Match': cursor.slice(5) } : {} })
      if (response.status !== 304) {
        if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('HTTP ' + response.status) }
        const events = intakeEvents(source.kind, await readIntakeBody(response.body, 2_000_000))
        for (const event of events) {
          if (this.get(source.spaceId, source.id).revision !== source.revision) throw new Error('Source configuration changed')
          await this.ingest({ ...event, correlationId: event.correlationId ?? response.headers.get('x-conclave-correlation-id') ?? undefined,
            sourceId: source.id, spaceId: source.spaceId, triggerId: source.triggerId ?? undefined })
        }
        const etag = response.headers.get('etag')
        cursor = etag ? 'etag:' + etag : events[0]?.eventId ?? null
      }
    } catch (e) { error = e instanceof Error ? e.message : String(e) }
    this.catalog.db.prepare('UPDATE intake_sources SET cursor=?,checked_at=?,error=? WHERE id=? AND revision=?')
      .run(cursor, Date.now(), error, source.id, source.revision)
    return this.get(source.spaceId, source.id)
  }

  start() {
    if (this.timer) return
    this.shutdown = new AbortController()
    this.timer = setInterval(() => {
      const due = this.catalog.db.prepare(`SELECT space_id,id FROM intake_sources WHERE json_extract(config,'$.enabled')=1
        AND json_extract(config,'$.kind')!='webhook' AND coalesce(checked_at,0) + json_extract(config,'$.intervalMinutes') * 60000 <= ?
        ORDER BY coalesce(checked_at,0) LIMIT 4`).all(Date.now())
      for (const row of due) void this.check(String(row.space_id), String(row.id)).catch(() => {})
    }, 5000)
    this.timer.unref()
  }

  async stop() {
    clearInterval(this.timer)
    this.timer = undefined
    this.shutdown.abort()
    await Promise.allSettled(this.pending.values())
  }
}
