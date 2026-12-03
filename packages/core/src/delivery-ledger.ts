import { createHash, randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { DeliveryRecord, DeliveryTarget, MatterInput, MANUAL_DELIVERY_TARGET_ID, DeliveryMaterial,
  type DeliveryReceipt, type RpcParsedParams, type RpcResult } from '@conclave/protocol'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'
import { writeArchive, writeWebhook } from './delivery-writer'
import type { WorkflowCatalog } from './workflow-catalog'

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Address = RpcParsedParams<'deliveries.removeTarget'>
type Revision = RpcParsedParams<'deliveries.preview'>

export function isDeliveryEcho(db: DatabaseSync, spaceId: string, correlationId?: string) {
  return Boolean(correlationId && db.prepare(
    'SELECT 1 FROM delivery_records WHERE space_id=? AND correlation_id=?'
  ).get(spaceId, correlationId))
}

export class DeliveryLedger {
  private readonly sending = new Map<string, Promise<DeliveryRecord>>()
  constructor(private readonly catalog: WorkflowCatalog, private readonly changed: (matterId: string) => void,
    private readonly trigger: (spaceId: string, triggerId: string, event: string) => void) {}

  get db() { return this.catalog.db }

  targets(spaceId: string) {
    this.catalog.requireSpace(spaceId)
    return [...this.db.prepare('SELECT data_json FROM delivery_targets WHERE space_id=? ORDER BY rowid').all(spaceId)
      .map(row => DeliveryTarget.parse(JSON.parse(String(row.data_json)))),
      DeliveryTarget.parse({ id: MANUAL_DELIVERY_TARGET_ID, spaceId, name: 'Manual', kind: 'channel_publish', route: { mode: 'manual' } })]
  }

  private archiveDirectory(spaceId: string, id: string) {
    const resource = this.catalog.resource(id)
    if ((resource.spaceId !== spaceId && resource.spaceId !== null) || resource.kind !== 'directory' ||
      resource.nodeId !== 'local' || resource.defaultAccess !== 'in_place' || !path.isAbsolute(resource.uriOrPath)) {
      throw new Rejection('delivery-writable-directory-required')
    }
    const directory = realpathSync(resource.uriOrPath)
    if (!statSync(directory).isDirectory()) throw new Rejection('delivery-writable-directory-required')
    return directory
  }

  saveTarget(input: RpcParsedParams<'deliveries.saveTarget'>) {
    this.catalog.requireSpace(input.spaceId)
    const target = DeliveryTarget.parse({ ...input, id: input.id ?? randomUUID() })
    if (target.id === MANUAL_DELIVERY_TARGET_ID) throw new Rejection('delivery-built-in-target')
    if (target.route.mode === 'archive') this.archiveDirectory(target.spaceId, target.route.resourceId)
    this.db.prepare(`INSERT INTO delivery_targets(space_id,id,data_json) VALUES(?,?,?)
      ON CONFLICT(space_id,id) DO UPDATE SET data_json=excluded.data_json`).run(target.spaceId, target.id, JSON.stringify(target))
    return target
  }

  removeTarget({ spaceId, id }: Address) {
    if (!this.db.prepare('DELETE FROM delivery_targets WHERE space_id=? AND id=?').run(spaceId, id).changes)
      throw new Rejection('delivery-target-not-found')
    return { ok: true } as const
  }

  list({ spaceId, matterId }: RpcParsedParams<'deliveries.list'>) {
    this.catalog.requireSpace(spaceId)
    return this.db.prepare(`SELECT data_json FROM delivery_records WHERE space_id=? AND (? IS NULL OR matter_id=?)
      ORDER BY updated_at DESC,rowid DESC`).all(spaceId, matterId ?? null, matterId ?? null)
      .map(row => DeliveryRecord.parse(JSON.parse(String(row.data_json))))
  }

  private get({ spaceId, id }: Address) {
    const row = this.db.prepare('SELECT data_json FROM delivery_records WHERE space_id=? AND id=?').get(spaceId, id)
    if (!row) throw new Rejection('delivery-not-found')
    return DeliveryRecord.parse(JSON.parse(String(row.data_json)))
  }

  private version(input: Revision) {
    const record = this.get(input)
    if (record.idempotencyKey !== input.idempotencyKey) throw new Rejection('delivery-draft-changed')
    return record
  }

  private matter(spaceId: string, id: string) {
    const matter = this.catalog.matter(id)
    if (matter.spaceId !== spaceId) throw new Rejection('matter-space-mismatch')
    return matter
  }

  private saveReviewMaterial(spaceId: string, matterId: string, id: string, kind: 'test' | 'diff', title: string, content: string) {
    const text = content.slice(0, 32000)
    const material = DeliveryMaterial.parse({ id, kind, title: title.slice(0, 200), text, digest: fingerprint(text) })
    this.db.prepare(`INSERT INTO delivery_review_materials(space_id,matter_id,material_id,data_json) VALUES(?,?,?,?)
      ON CONFLICT(space_id,matter_id,material_id) DO UPDATE SET data_json=excluded.data_json
      WHERE data_json<>excluded.data_json`).run(spaceId, matterId, id, JSON.stringify(material))
  }

  captureReview(spaceId: string, matterId: string, conversation: string, review: NonNullable<RpcResult<'workspace.testReview'>>) {
    const { check, folders } = review
    this.saveReviewMaterial(spaceId, matterId, 'test:' + conversation, 'test', check.command,
      [new Date(check.at).toISOString(), check.passed ? 'PASS' : 'FAIL', check.command, check.summary].join('\n'))
    for (const folder of folders) {
      if (!folder.files.length) continue
      const changes = folder.files.map(f => [f.kind, f.path, '+' + (f.additions ?? '?'), '-' + (f.deletions ?? '?')].join(' '))
      this.saveReviewMaterial(spaceId, matterId, 'stat:' + fingerprint([conversation, folder.path]), 'diff',
        'Diff · ' + (folder.branch ?? folder.path), changes.join('\n'))
    }
  }

  capturePatch(spaceId: string, matterId: string, conversation: string, project: string, file: string, patch: string) {
    this.saveReviewMaterial(spaceId, matterId, 'patch:' + fingerprint([conversation, project, file]), 'diff', file, patch)
  }

  materials(spaceId: string, matterId: string): DeliveryMaterial[] {
    const matter = this.matter(spaceId, matterId)
    const items: DeliveryMaterial[] = [{ id: 'summary', kind: 'summary', title: matter.title, text: matter.body.slice(0, 32000) }]
    const reviews = this.db.prepare('SELECT data_json FROM delivery_review_materials WHERE space_id=? AND matter_id=? ORDER BY rowid').all(spaceId, matterId)
    for (const row of reviews) items.push(DeliveryMaterial.parse(JSON.parse(String(row.data_json))))
    for (const row of this.db.prepare(`SELECT json_extract(data_json,'$.id') AS id,
        json_extract(data_json,'$.agent') AS agent,json_extract(data_json,'$.reply') AS reply
      FROM workspace_room_messages WHERE space_id=? AND (matter_id=? OR tab_id=?) AND json_extract(data_json,'$.reply') IS NOT NULL
      ORDER BY rowid DESC LIMIT 100`).all(spaceId, matterId, matterId)) {
      items.push({ id: 'reply:' + row.id, kind: 'summary', title: String(row.agent), text: String(row.reply).slice(0, 32000) })
    }
    for (const media of matter.media) items.push({ id: 'media:' + media.id, kind: 'media', title: media.name || media.kind,
      text: media.url ?? media.attachmentId ?? media.id })
    const artifacts = new Map(this.catalog.artifacts({ spaceId, matterId }).map(a => [a.id, a]))
    for (const run of this.catalog.runs({ spaceId, matterId })) {
      for (const a of this.catalog.artifacts({ spaceId, runId: run.id })) artifacts.set(a.id, a)
      for (const step of this.catalog.steps(run.id)) {
        if (step.outputSummary) items.push({ id: 'summary:' + step.id, kind: 'summary', title: step.stepKey, text: step.outputSummary })
        if (step.exitCode !== null) items.push({ id: 'test:' + step.id, kind: 'test', title: step.stepKey,
          text: [step.status, 'exit ' + step.exitCode, step.outputSummary ?? step.error].filter(Boolean).join('\n') })
      }
    }
    for (const a of artifacts.values()) {
      const kind = a.kind === 'diff_summary' ? 'diff' : a.kind === 'log_bundle' ? 'test' :
        a.kind === 'media' || a.kind === 'media_bundle' ? 'media' : 'artifact'
      const description = [a.metadata.summary, a.metadata.text, a.metadata.relativePath].find((v): v is string => typeof v === 'string')
      items.push({ id: 'artifact:' + a.id, kind, title: a.title, digest: a.digest ?? undefined,
        text: [description ?? a.uriOrPath, 'v' + a.revision].join('\n').slice(0, 32000) })
    }
    return items
  }

  draft(input: RpcParsedParams<'deliveries.draft'>) {
    const { spaceId, matterId, publicationId, body, targetId } = input
    const matter = this.matter(spaceId, matterId)
    const publication = publicationId ? matter.publications.find(p => p.id === publicationId) : undefined
    if (publicationId && !publication) throw new Rejection('publication-not-found')
    const binding = this.targets(spaceId).find(t => t.id === targetId)
    if (!binding) throw new Rejection('delivery-target-not-found')
    const target = binding.id === MANUAL_DELIVERY_TARGET_ID && publication ? { ...binding, name: publication.channel, account: publication.account } : binding
    const archiveDirectory = target.route.mode === 'archive' ? this.archiveDirectory(spaceId, target.route.resourceId) : undefined
    const available = new Map(this.materials(spaceId, matterId).map(item => [item.id, item]))
    const materials = [...new Set(input.materialIds)].sort().map(id => {
      const item = available.get(id)
      if (!item) throw new Rejection('delivery-material-not-found')
      return item
    })
    if (!body.trim() && !materials.length) throw new Rejection('delivery-empty')
    const key = 'dlv-' + fingerprint([spaceId, matterId, publicationId, publication?.channel, publication?.titleOverride, publication?.assetVersion, publication?.scheduledAt,
      publication?.account, target.id, target.kind, target.route, archiveDirectory, target.name, target.account, body, materials])
    return runInTransaction(this.db, () => {
      const existing = this.db.prepare('SELECT id FROM delivery_records WHERE idempotency_key=?').get(key)
      const old = input.editing ? this.version({ spaceId, ...input.editing }) : undefined
      if (old && (old.matterId !== matterId || old.status !== 'preview' && old.status !== 'draft'))
        throw new Rejection('delivery-draft-sealed')
      if (existing) {
        if (old && old.id !== existing.id) {
          this.db.prepare('DELETE FROM delivery_records WHERE id=?').run(old.id)
          this.changed(matterId)
        }
        return this.get({ id: String(existing.id), spaceId })
      }
      const now = Date.now()
      const record = DeliveryRecord.parse({ id: old?.id ?? randomUUID(), spaceId, matterId, matterTitle: matter.title, publicationId,
        publication, target, archiveDirectory, idempotencyKey: key, correlationId: old?.correlationId ?? 'inbound-echo-ignore:' + randomUUID(),
        status: 'draft', body, materials, createdAt: old?.createdAt ?? now, updatedAt: now })
      if (!old) return this.insert(record)
      this.db.prepare('UPDATE delivery_records SET idempotency_key=?,data_json=?,updated_at=? WHERE id=?')
        .run(key, JSON.stringify(record), now, old.id)
      this.changed(matterId)
      return record
    })
  }

  private insert(record: DeliveryRecord) {
    this.db.prepare(`INSERT INTO delivery_records(id,space_id,matter_id,idempotency_key,correlation_id,updated_at,data_json)
      VALUES(?,?,?,?,?,?,?)`).run(record.id, record.spaceId, record.matterId, record.idempotencyKey, record.correlationId, record.updatedAt, JSON.stringify(record))
    this.changed(record.matterId)
    return record
  }

  recordCommit(input: { spaceId: string; matterId: string; project: string; message: string; sha: string }) {
    const matter = this.matter(input.spaceId, input.matterId)
    const key = 'dlv-' + fingerprint([input.spaceId, input.matterId, 'git_commit', input.project, input.sha])
    const old = this.db.prepare('SELECT id FROM delivery_records WHERE idempotency_key=?').get(key)
    if (old) return this.get({ spaceId: input.spaceId, id: String(old.id) })
    const now = Date.now()
    return this.insert(DeliveryRecord.parse({ id: randomUUID(), spaceId: input.spaceId, matterId: input.matterId,
      matterTitle: matter.title, target: { id: MANUAL_DELIVERY_TARGET_ID, spaceId: input.spaceId, name: input.project.slice(-200),
        kind: 'git_commit', route: { mode: 'manual' } }, idempotencyKey: key, correlationId: 'inbound-echo-ignore:' + randomUUID(),
      status: 'verified', body: input.message, receipt: { commitSha: input.sha }, materials: [], createdAt: now, updatedAt: now }))
  }

  private update(record: DeliveryRecord, patch: Partial<DeliveryRecord>) {
    const next = { ...record, ...patch, updatedAt: Date.now() }
    this.db.prepare('UPDATE delivery_records SET data_json=?,updated_at=? WHERE id=?')
      .run(JSON.stringify(next), next.updatedAt, record.id)
    this.changed(record.matterId)
    return next
  }

  preview(input: Revision) {
    return runInTransaction(this.db, () => {
      const record = this.version(input)
      return record.status === 'draft' ? this.update(record, { status: 'preview' }) : record
    })
  }

  private receipt(record: DeliveryRecord, receipt: DeliveryReceipt, status: 'verified' | 'sent') {
    return runInTransaction(this.db, () => {
      if (record.publicationId && receipt.url && status === 'verified') {
        const matter = this.catalog.db.prepare('SELECT id FROM matters WHERE id=? AND space_id=?').get(record.matterId, record.spaceId)
        if (matter) {
          const source = this.catalog.matter(record.matterId)
          this.catalog.saveMatter({ ...source, publications: source.publications.map(p => p.id === record.publicationId &&
            p.assetVersion === record.publication?.assetVersion && p.account === record.publication?.account
            ? { ...p, status: 'published', externalUrl: receipt.url } : p) })
        }
      }
      return this.update(record, { status, receipt, reconcile: false, error: undefined })
    })
  }

  confirm(input: Revision) {
    const sending = this.sending.get(input.id)
    if (sending) { this.version(input); return sending }
    const claimed = runInTransaction(this.db, () => this.claim(input))
    if (!claimed.dispatch) return Promise.resolve(claimed.record)
    const request = this.send(claimed.record).finally(() => this.sending.delete(input.id))
    this.sending.set(input.id, request)
    return request
  }

  private claim(input: Revision) {
    const record = this.version(input)
    if (record.status === 'verified' || record.status === 'sent' || record.reconcile) return { dispatch: false, record }
    if (record.status !== 'preview' && record.status !== 'failed') throw new Rejection('delivery-preview-required')
    if (record.target.route.mode === 'manual') throw new Rejection('delivery-manual-receipt-required')
    const target = this.targets(input.spaceId).find(t => t.id === record.target.id)
    if (!target || target.name !== record.target.name || target.kind !== record.target.kind ||
        target.account !== record.target.account || JSON.stringify(target.route) !== JSON.stringify(record.target.route))
      throw new Rejection('delivery-destination-changed')
    if (target.route.mode === 'archive' && this.archiveDirectory(input.spaceId, target.route.resourceId) !== record.archiveDirectory)
      throw new Rejection('delivery-destination-changed')
    // A crash after dispatch cannot distinguish an accepted write from a lost response.
    const claimed = this.update(record, { status: 'failed', reconcile: true, error: 'delivery-awaiting-receipt' })
    return { dispatch: true, record: claimed }
  }

  private async send(record: DeliveryRecord) {
    const route = record.target.route
    try {
      let receipt: DeliveryReceipt
      let acceptedOnly = false
      if (route.mode === 'webhook') {
        const result = await writeWebhook(record, route.url)
        receipt = result.receipt
        acceptedOnly = result.acceptedOnly
      } else if (route.mode === 'archive' && record.archiveDirectory) receipt = await writeArchive(record, record.archiveDirectory)
      else throw new Rejection('delivery-manual-receipt-required')
      const verified = !acceptedOnly && Object.values(receipt).some(Boolean) && record.target.requireReceipt
      return this.receipt(record, receipt, verified ? 'verified' : 'sent')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const retryable = error instanceof Rejection && /^delivery-http-(400|401|403|404|405|413|415|422|429)$/.test(error.reason)
      return this.update(record, { status: 'failed', error: message.slice(0, 1000), reconcile: !retryable })
    }
  }

  backfill(input: RpcParsedParams<'deliveries.backfill'>) {
    return runInTransaction(this.db, () => this.seal(input))
  }

  private seal(input: RpcParsedParams<'deliveries.backfill'>) {
    const record = this.version(input)
    if (this.sending.has(record.id)) throw new Rejection('delivery-in-flight')
    if (record.status === 'verified') {
      if (record.receipt?.url !== input.url) throw new Rejection('delivery-receipt-sealed')
      return record
    }
    if (record.status === 'draft') throw new Rejection('delivery-preview-required')
    return this.receipt(record, { ...record.receipt, url: input.url }, 'verified')
  }

  ingest(input: RpcParsedParams<'deliveries.ingest'>): RpcResult<'deliveries.ingest'> {
    const { spaceId, sourceId, eventId, title, body, triggerId } = input
    const space = this.catalog.space(spaceId)
    if (isDeliveryEcho(this.db, spaceId, input.correlationId)) return { outcome: 'ignored_echo' }
    return runInTransaction(this.db, () => {
      const duplicate = this.db.prepare('SELECT matter_id FROM delivery_inbound_events WHERE space_id=? AND source_id=? AND event_id=?').get(spaceId, sourceId, eventId)
      if (duplicate) return { outcome: 'duplicate', matterId: String(duplicate.matter_id) }
      const matter = this.catalog.saveMatter(MatterInput.parse({ spaceId, title: title.slice(0, 200), body: body?.slice(0, 100000) ?? '', triage: true,
        stage: space.stages[0]?.key ?? 'inbox', externalRef: { connectorId: sourceId, externalKey: eventId,
          url: null, snapshotMarkdown: body?.slice(0, 50000) ?? null, fetchedAt: Date.now() } }))
      this.db.prepare('INSERT INTO delivery_inbound_events(space_id,source_id,event_id,matter_id) VALUES(?,?,?,?)')
        .run(spaceId, sourceId, eventId, matter.id)
      if (triggerId) this.trigger(spaceId, triggerId, fingerprint([sourceId, eventId]))
      this.changed(matter.id)
      return { outcome: 'accepted', matterId: matter.id }
    })
  }
}
