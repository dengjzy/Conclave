import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { migrateCoreDatabase } from './core-database'
import { IntakeSources } from './intake-sources'
import { intakeEvents } from './intake-feed'
import { WorkflowCatalog } from './workflow-catalog'

it('upgrades a populated v76 database atomically and preserves existing records when reopening', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 76)
    const spaces = db.prepare('SELECT * FROM workbench_spaces_v2').all()
    expect(spaces.length).toBeGreaterThan(0)
    const views = db.prepare('SELECT * FROM saved_workbench_views').all()
    migrateCoreDatabase(db)
    migrateCoreDatabase(db)
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(78)
    expect(db.prepare('SELECT * FROM workbench_spaces_v2').all()).toEqual(spaces)
    expect(db.prepare('SELECT * FROM saved_workbench_views').all()).toEqual(views)
    expect(db.prepare('SELECT name FROM sqlite_schema').all().map(r => r.name)).toEqual(expect.arrayContaining([
      'workspace_panes', 'external_app_outputs', 'toolkit_bundles', 'delivery_records', 'intake_sources']))
  } finally { db.close() }
})

it('polls an issue list once across concurrent checks and reuses its HTTP cursor after restart', async () => {
  const db = new DatabaseSync(':memory:')
  const seen: Array<string | undefined> = []
  const server = createServer((req, res) => {
    seen.push(req.headers['if-none-match'])
    if (req.headers['if-none-match'] === '"batch1"') res.writeHead(304).end()
    else res.writeHead(200, { etag: '"batch1"' }).end(JSON.stringify([{ id: 18, title: 'Night export', metadata: { correlationId: 'same-write' } }]))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected loopback address')
  const events: unknown[] = []
  try {
    migrateCoreDatabase(db)
    const catalog = new WorkflowCatalog(db)
    const intake = new IntakeSources(catalog, event => events.push(event))
    const source = intake.save({ spaceId: 'default', name: 'Studio feed', kind: 'github', url: 'http://127.0.0.1:' + addr.port,
      intervalMinutes: 10, enabled: true, triggerId: null })
    await Promise.all([intake.check('default', source.id), intake.check('default', source.id)])
    const reopened = new IntakeSources(catalog, event => events.push(event))
    expect((await reopened.check('default', source.id)).cursor).toBe('etag:"batch1"')
    expect(seen).toEqual([undefined, '"batch1"'])
    expect(events).toEqual([expect.objectContaining({ title: 'Night export', correlationId: 'same-write', spaceId: 'default' })])
    expect(() => intake.remove('other', source.id)).toThrow('source-not-found')
    expect(() => intake.save({ ...source, revision: 0 })).toThrow('revision-conflict')
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); db.close() }
})

it('reads Atom and RSS without resolving external entities', () => {
  expect(intakeEvents('rss', '<feed><entry><id>42</id><title>Review &amp; ship</title><summary><![CDATA[Output]]></summary></entry></feed>'))
    .toEqual([{ eventId: '42', title: 'Review & ship', body: 'Output', correlationId: undefined }])
  expect(intakeEvents('rss', '<rss><channel><item><link>urn:1</link><title>Update</title></item></channel></rss>')[0]?.eventId).toBe('urn:1')
  expect(() => intakeEvents('rss', '<!DOCTYPE feed><feed/>')).toThrow('DTD')
})

it.each(['disabled', 'revised', 'rotated'] as const)('rechecks a %s webhook before accepting a received body', async change => {
  const db = new DatabaseSync(':memory:')
  migrateCoreDatabase(db)
  const events: string[] = []
  const intake = new IntakeSources(new WorkflowCatalog(db), event => events.push(event.eventId))
  const source = intake.save({ spaceId: 'default', name: 'Review link', kind: 'webhook', url: null,
    intervalMinutes: 5, enabled: true, triggerId: null })
  const auth = intake.webhookKey(source.spaceId, source.id)
  const server = createServer((req, res) => {
    req.once('data', () => {
      if (change === 'rotated') intake.webhookKey(source.spaceId, source.id)
      else intake.save({ ...source, enabled: change !== 'disabled', name: 'Reconfigured' })
    })
    void intake.receive(source.id, req, res)
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected loopback HTTP address')
    const response = await fetch('http://127.0.0.1:' + address.port, {
      method: 'POST', body: JSON.stringify({ eventId: 'review', title: 'Review output' }),
      headers: { Authorization: 'Bearer ' + auth.key }
    })
    expect(response.status).toBe(change === 'rotated' ? 401 : 409)
    expect(events).toEqual([])
    expect(intake.list(source.spaceId)[0]?.cursor).toBeNull()
    await response.body?.cancel()
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    db.close()
  }
})
