import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'

const exec = promisify(execFile)
const sandbox = fileURLToPath(new URL('./sandbox.mjs', import.meta.url))
const bridge = fileURLToPath(new URL('../../../../conclave-bridge/bin/conclave-bridge.mjs', import.meta.url))
const output = path.resolve(process.argv[2] ?? await mkdtemp(path.join(os.tmpdir(), 'conclave-bridge-evidence-')))
await mkdir(output, { recursive: true })
const metadata = path.join(output, 'sandbox.json')
const token = randomBytes(32).toString('hex')
await exec(process.execPath, [sandbox, 'start', '--out', output], {
  env: { ...process.env, CONCLAVE_VERIFY_BRIDGE_TOKEN: token }
})
let child, closed, rpc
try {
  const box = JSON.parse(await readFile(metadata, 'utf8'))
  const endpoint = JSON.parse(await readFile(path.join(box.home, 'core.json'), 'utf8'))
  const config = path.join(box.scratchDir, 'bridge.json')
  const state = path.join(box.scratchDir, 'bridge.sqlite')
  const archive = path.join(box.scratchDir, 'archive')
  const externalId = 'bridge-live:ticket-42'
  await writeFile(config, JSON.stringify({
    token,
    conclaveUrl: `http://127.0.0.1:${endpoint.port}`,
    conclaveToken: endpoint.token,
    connectors: { webhook: { dir: box.sampleRepo, agent: 'codex', autoStart: false } },
    workspaceRoots: [box.sampleRepo],
    exitTargets: [{ id: 'local-archive', kind: 'archive', root: archive }]
  }), { mode: 0o600 })
  child = spawn(process.execPath, [bridge, 'start', '--host', '127.0.0.1', '--port', '0', '--config', config, '--state', state], {
    stdio: ['ignore', 'pipe', 'inherit']
  })
  closed = new Promise(resolve => child.once('close', resolve))
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Bridge did not start')), 10_000)
    const lines = readline.createInterface({ input: child.stdout })
    lines.on('line', line => {
      const match = /listening at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) { clearTimeout(timer); resolve(match[1]) }
    })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); reject(new Error(`Bridge exited (${code})`)) })
  })
  await writeFile(path.join(box.home, 'exits.json'), JSON.stringify({ actions: [{
    id: 'archive-through-bridge', label: 'Archive through Bridge', kind: 'webhook', url: `${url}/hooks/conclave/exit`, tokenEnv: 'CONCLAVE_VERIFY_BRIDGE_TOKEN'
  }] }), { mode: 0o600 })
  const response = await fetch(`${url}/hooks/intake/webhook`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ externalId, title: 'Live intake', body: 'Intake from the real Bridge process.' }),
    signal: AbortSignal.timeout(10_000)
  })
  const intake = await response.json()
  assert.equal(response.status, 201, JSON.stringify(intake))
  rpc = await connectRpc(box.wsUrl)
  const line = await rpc.call('conversations.get', { id: intake.item.line_id })
  assert.equal(line.title, 'Live intake')
  assert.equal(line.sessionId, null)
  assert.match(line.draftText, /\.conclave\/inbox\//)
  assert.match(await readFile(path.join(box.sampleRepo, line.draftText), 'utf8'), /real Bridge process/)
  const exit = await rpc.call('lines.runExit', { id: line.id, actionId: 'archive-through-bridge' })
  assert.equal(exit.ok, true, JSON.stringify(exit))
  const db = new DatabaseSync(state, { readOnly: true })
  try {
    const receipts = db.prepare('SELECT * FROM delivery_receipts').all()
    assert.equal(receipts.length, 1)
    const [receipt] = receipts
    assert.equal(receipt.line_id, line.id)
    assert.equal(receipt.target, 'local-archive')
    assert.equal(receipt.status, 'delivered')
    const payload = JSON.parse(receipt.payload_json)
    assert.equal(payload.event, 'line.exit')
    assert.equal(payload.origin.externalId, line.origin.externalId)
    assert.match(await readFile(path.join(archive, receipt.idempotency_key, 'line-index.md'), 'utf8'), /Live intake/)
    await writeFile(path.join(output, 'bridge-result.json'), JSON.stringify({ lineId: line.id, entryFile: line.draftText, receipt, exit }, null, 2) + '\n')
  } finally { db.close() }
  console.log(`bridge-rpc: ok · webhook → Line → exit → SQLite receipt · ${output}`)
} finally {
  rpc?.close()
  if (child) {
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
    await closed
    clearTimeout(timer)
  }
  await exec(process.execPath, [sandbox, 'stop', '--sandbox', metadata])
}
