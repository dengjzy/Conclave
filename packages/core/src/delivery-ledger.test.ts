import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MANUAL_DELIVERY_TARGET_ID, MatterInput, ResourceInput } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { NodeMesh } from './node-mesh'
import { DeliveryLedger } from './delivery-ledger'
import { WorkflowCatalog } from './workflow-catalog'

describe('delivery ledger', () => {
  let dir: string
  let store: CoreDatabase
  let catalog: WorkflowCatalog
  let ledger: DeliveryLedger
  let matterId: string
  const triggered = vi.fn()
  const scope = { spaceId: 'default' }
  function reopen() {
    store = new CoreDatabase(path.join(dir, 'conclave.db'))
    new NodeMesh(store.database(), dir)
    catalog = new WorkflowCatalog(store.database())
    ledger = new DeliveryLedger(catalog, () => {}, triggered)
  }
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'conclave-receipts-'))
    reopen()
    triggered.mockClear()
    matterId = catalog.saveMatter(MatterInput.parse({ ...scope, title: 'Review outputs', stage: 'review',
      body: '18 regression checks passed',
      publications: [{ id: 'short', channel: 'Bilibili', account: 'Studio', assetVersion: 'v4', status: 'review' }] })).id
  })
  afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const draft = (targetId: string) => ledger.draft({ ...scope, matterId, targetId, body: 'Approved copy', materialIds: ['summary'] })

  it('freezes per-target materials and survives reopen, manual backfill and double-confirm', async () => {
    const manual = ledger.draft({ ...scope, matterId, targetId: MANUAL_DELIVERY_TARGET_ID, publicationId: 'short', body: 'Clip', materialIds: ['summary'] })
    const address = { ...scope, id: manual.id, idempotencyKey: manual.idempotencyKey }
    expect(() => ledger.confirm(address)).toThrow('delivery-preview-required')
    expect(() => ledger.backfill({ ...address, url: 'https://example.org/v4' })).toThrow('delivery-preview-required')
    ledger.preview(address)
    const matter = catalog.matter(matterId)
    catalog.saveMatter({ ...matter, body: 'Changed' })
    const sealed = ledger.backfill({ ...address, url: 'https://example.org/v4' })
    expect(sealed).toMatchObject({ status: 'verified', materials: [{ text: '18 regression checks passed' }], target: { account: 'Studio' } })
    expect(catalog.matter(matterId).publications[0]).toMatchObject({ status: 'published', externalUrl: 'https://example.org/v4' })
    expect(() => ledger.backfill({ ...address, url: 'https://example.org/other' })).toThrow('delivery-receipt-sealed')
    store.close()
    reopen()
    expect(await ledger.confirm(address)).toEqual(sealed)
    expect(() => ledger.preview({ ...address, spaceId: 'other' })).toThrow('delivery-not-found')
    expect(ledger.recordCommit({ ...scope, matterId, sha: 'b'.repeat(40), project: dir, message: 'fix resume' }).receipt?.commitSha).toBe('b'.repeat(40))
    expect(ledger.list({ ...scope, matterId })).toHaveLength(2)
  })

  it('sends a single external write, ignores its echo and accepts unrelated source events once', async () => {
    const requests: string[] = []
    const server = createServer((req, res) => {
      requests.push(String(req.headers['x-conclave-correlation-id']))
      res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 219, url: 'https://example.org/219' }))
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('expected loopback HTTP server')
      const target = ledger.saveTarget({ ...scope, name: 'PR', kind: 'pr_review', template: '', requireReceipt: true,
        route: { mode: 'webhook', url: 'http://127.0.0.1:' + addr.port } })
      const record = draft(target.id)
      expect(draft(target.id).id).toBe(record.id)
      ledger.preview(record)
      const result = await Promise.all([ledger.confirm(record), ledger.confirm(record)])
      expect(requests).toEqual([record.correlationId])
      expect(result[0]).toEqual(result[1])
      expect(result[0]).toMatchObject({ status: 'verified', receipt: { externalId: '219' } })
      const event = { ...scope, sourceId: 'github', eventId: '219', title: 'Received update', triggerId: 'hook' }
      expect(ledger.ingest({ ...event, correlationId: record.correlationId })).toEqual({ outcome: 'ignored_echo' })
      expect(triggered).not.toHaveBeenCalled()
      expect(ledger.ingest(event).outcome).toBe('accepted')
      expect(ledger.ingest(event).outcome).toBe('duplicate')
      expect(triggered).toHaveBeenCalledTimes(1)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(done => server.close(() => done()))
    }
  })

  it('invalidates superseded previews and pins reviewed patch and test content for each target', async () => {
    const targetId = MANUAL_DELIVERY_TARGET_ID
    const original = draft(targetId)
    ledger.preview(original)
    ledger.captureReview(scope.spaceId, matterId, 'room', { check: { at: 15000, passed: true, command: 'pnpm test', summary: '18 passed' },
      folders: [{ path: '/repo', branch: 'fix', head: null, commits: null, files: [{ path: 'resume.ts', oldPath: null, kind: 'modified', additions: 3, deletions: 1 }] }] })
    ledger.capturePatch(scope.spaceId, matterId, 'room', '/repo', 'resume.ts', '+ clearResumeLock()')
    const materials = ledger.materials(scope.spaceId, matterId).filter(m => m.kind === 'test' || m.kind === 'diff')
    expect(materials).toHaveLength(3)
    const updated = ledger.draft({ ...scope, matterId, targetId, body: 'Second edit', materialIds: materials.map(m => m.id),
      editing: { id: original.id, idempotencyKey: original.idempotencyKey } })
    expect(ledger.list({ ...scope, matterId })).toHaveLength(1)
    expect(updated.id).toBe(original.id)
    expect(updated.idempotencyKey).not.toBe(original.idempotencyKey)
    expect(() => ledger.confirm(original)).toThrow('delivery-draft-changed')
    expect(() => ledger.backfill({ ...original, url: 'https://example.org/obsolete' })).toThrow('delivery-draft-changed')
    ledger.capturePatch(scope.spaceId, matterId, 'room', '/repo', 'resume.ts', '+ newEdit()')
    const preview = ledger.preview(updated)
    expect(preview.materials.map(m => m.text)).toContain('+ clearResumeLock()')
    expect(preview.materials.find(m => m.kind === 'test')?.text).toContain('18 passed')
    expect(ledger.backfill({ ...updated, url: 'https://example.org/manual' }).status).toBe('verified')
    expect(await ledger.confirm(updated)).toMatchObject({ receipt: { url: 'https://example.org/manual' } })
  })

  it('exports once into the configured writable directory, seals its content digest and rejects read-only roots', async () => {
    const resource = catalog.saveResource(ResourceInput.parse({ ...scope, kind: 'directory', label: 'Exports',
      uriOrPath: dir, defaultAccess: 'read_only' }))
    const spec = { ...scope, name: 'Archive', kind: 'local_archive' as const, template: '', requireReceipt: true,
      route: { mode: 'archive' as const, resourceId: resource.id } }
    expect(() => ledger.saveTarget(spec)).toThrow('delivery-writable-directory-required')
    catalog.saveResource({ ...resource, defaultAccess: 'in_place' })
    const record = draft(ledger.saveTarget(spec).id)
    ledger.preview(record)
    const sent = await ledger.confirm(record)
    expect(sent.status).toBe('verified')
    const bytes = readFileSync(path.join(dir, record.idempotencyKey + '.json'))
    expect(JSON.parse(bytes.toString()).metadata.correlationId).toBe(record.correlationId)
    expect(sent.receipt?.externalId).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(await ledger.confirm(record)).toEqual(sent)
    expect(readdirSync(dir).filter(file => file.endsWith('.json'))).toHaveLength(1)
  })

  it('requires reconciliation after an ambiguous remote response, including after restart', async () => {
    let calls = 0
    const server = createServer((_req, res) => { calls++; res.writeHead(503).end() })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('expected loopback HTTP server')
      const target = ledger.saveTarget({ ...scope, name: 'Tracker', kind: 'issue_tracker_comment', template: '', requireReceipt: true,
        route: { mode: 'webhook', url: 'http://127.0.0.1:' + address.port } })
      const rec = draft(target.id)
      ledger.preview(rec)
      expect(await ledger.confirm(rec)).toMatchObject({ status: 'failed', reconcile: true })
      store.close()
      reopen()
      expect(await ledger.confirm(rec)).toMatchObject({ status: 'failed', reconcile: true })
      expect(calls).toBe(1)
      expect(ledger.backfill({ ...rec, url: 'https://example.org/reconciled' }).status).toBe('verified')
    } finally {
      server.closeAllConnections()
      await new Promise<void>(done => server.close(() => done()))
    }
  })
})
