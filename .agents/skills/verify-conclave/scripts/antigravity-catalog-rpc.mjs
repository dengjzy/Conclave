import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'
import { requestDaemon } from '../../../../scripts/daemon-rpc.mjs'
import { sandbox, until, writeJson } from './fixtures/federation-sandbox.mjs'

const evidence = path.resolve(process.argv[2] ?? await mkdtemp(path.join(os.tmpdir(), 'conclave-agy-catalog-')))
const box = await sandbox('start', '--out', evidence, '--fake-agy')
const metadata = path.join(evidence, 'sandbox.json')
const profile = path.join(box.scratchDir, 'agy-profile')
const native = path.join(profile, 'antigravity-cli')
const events = async () => (await readFile(path.join(profile, 'probe-events.jsonl'), 'utf8')).trim().split('\n').map(row => JSON.parse(row))
const sessions = async () => (await requestDaemon(box.daemonSocket, 'list')).sessions

function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (error) { if (error.code === 'ESRCH') return false; throw error }
}

let rpc, db
try {
  await writeJson(path.join(evidence, 'doctor.json'), await sandbox('doctor', '--sandbox', metadata))
  rpc = await connectRpc(box.wsUrl)
  db = new DatabaseSync(path.join(box.home, 'conclave.db'), { readOnly: true })
  const jobs = () => db.prepare('SELECT data FROM conversation_deletions').all().map(row => JSON.parse(row.data))
  const results = []
  for (const stop of ['graceful', 'force']) {
    if (stop === 'force') await writeFile(path.join(profile, 'ignore-term'), '')
    const start = Date.now()
    const catalog = await rpc.call('conversations.chatCatalog', { agent: 'antigravity', refresh: true })
    const received = Date.now()
    assert.equal(catalog?.models[0]?.label, 'Fixture model')
    const id = catalog.models[0].id
    const job = jobs().find(entry => entry.entries.some(e => e.session.id === id))
    assert.ok(job?.probe && job.ready && job.processSessionId, 'durable cleanup must be active when the RPC returns')
    const daemonSession = (await sessions()).find(entry => entry.sessionId === job.processSessionId)
    assert.equal(daemonSession?.exited, false)
    const launch = (await events()).find(event => event.id === id && event.event === 'launch')
    assert.ok(launch && alive(launch.pid))
    assert.deepEqual(launch.args, ['acp', '--stdio', '--include-default-customizations=false'])
    const sql = db.prepare("SELECT data FROM agent_catalogs WHERE agent='antigravity' AND account='default'").get()
    assert.deepEqual(JSON.parse(sql.data), catalog)
    const file = path.join(native, 'conversations', id + '.db')
    assert.ok(existsSync(file))

    if (stop === 'graceful') await writeFile(path.join(profile, id + '.stop'), '')
    await until(() => !alive(launch.pid), 'probe process exit')
    const exitObserved = Date.now()
    await until(async () => !jobs().some(entry => entry.rootId === job.rootId) && !(await sessions()).some(entry => entry.sessionId === job.processSessionId), 'daemon release and durable cleanup')
    assert.ok(!existsSync(file) && !existsSync(path.join(native, 'brain', id)))
    const summary = new DatabaseSync(path.join(native, 'conversation_summaries.db'), { readOnly: true })
    try {
      assert.equal(summary.prepare('SELECT 1 FROM conversation_summaries WHERE conversation_id = ?').get(id), undefined)
    } finally { summary.close() }
    const frames = (await events()).filter(event => event.id === id).map(event => event.event)
    assert.deepEqual(frames.filter(method => !['launch', 'SIGTERM', 'exit'].includes(method)), ['initialize', 'authenticate', 'session/new'])
    assert.ok(frames.includes('SIGTERM'))
    assert.equal(frames.includes('exit'), stop === 'graceful')
    results.push({ stop, id, rpcMs: received - start, exitObservedAfterRpcMs: exitObserved - received,
      daemonSessionAtReply: daemonSession.sessionId, readyAtReply: job.ready, catalogPersisted: true,
      sessionReleased: true, nativeFilesRemoved: true, summaryRemoved: true, jobRemoved: true, frames })
  }
  await writeJson(path.join(evidence, 'catalog-result.json'), { daemon: box.daemonBackend, results })
  console.log('antigravity-catalog-rpc: passed · ' + evidence)
} finally {
  rpc?.close()
  db?.close()
  await sandbox('stop', '--sandbox', metadata)
}
