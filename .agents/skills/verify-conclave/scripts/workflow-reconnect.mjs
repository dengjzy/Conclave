import { sandboxEnvironment } from './fixtures/sandbox-environment.mjs'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, access, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'
import { seedHistory, readHistory, delayedWorker } from './fixtures/recovery-workflow.mjs'

const exec = promisify(execFile)
const dir = path.dirname(fileURLToPath(import.meta.url))
const evidence = process.argv[2] ?? (await mkdtemp(path.join(os.tmpdir(), 'conclave-reconnect-')))
const sandboxFile = path.join(evidence, 'sandbox.json')
const sandbox = (...args) => exec(process.execPath, [path.join(dir, 'sandbox.mjs'), ...args])
async function until(probe, name) {
  const end = Date.now() + 25_000
  do {
    if (await probe()) return
    await delay(40)
  } while (Date.now() < end)
  throw new Error('Timed out awaiting ' + name)
}
const fixture = await mkdtemp(path.join(os.tmpdir(), 'conclave-v72-fixture-'))
async function bootFromHistory() {
  try {
    const history = await seedHistory(fixture)
    await sandbox('start', '--out', evidence, '--fake-agents', '--history-fixture', fixture)
    return history
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
}
const history = await bootFromHistory()
const state = JSON.parse(await readFile(sandboxFile, 'utf8'))
const mark = (name) => writeFile(path.join(state.home, 'chat-reconnect-' + name), '')
let connection
let worker
try {
  worker = await delayedWorker(state.scratchDir, history.token)
  await sandbox('doctor', '--sandbox', sandboxFile)
  connection = await connectRpc(state.wsUrl)
  assert.ok(connection.features.includes('workflow-runs-v2'))
  const imported = await readHistory(connection, history, state.home)
  const runs = await worker.start(connection, history.matter, until)
  const { id } = await connection.call('conversations.create', { agent: 'claude', projectPaths: [state.sampleRepo] })
  const items = []
  const deltas = []
  function subscribe() {
    connection.on('conversations.chatItems', (value) => {
      if (value.conversationId === id) items.push(...value.items)
    })
    connection.on('conversations.chatDelta', (value) => {
      if (value.conversationId === id) deltas.push(value)
    })
  }
  subscribe()
  await connection.call('conversations.watchChat', { id })
  await connection.call('conversations.send', { id, text: 'verify-workflow-reconnect' })
  await until(() => items.some((item) => item.kind === 'assistant' && item.streaming), 'initial chat item')
  await mark('before')
  await until(() => deltas.some((row) => row.append === 'before/'), 'first chatDelta')
  // Only the core PID returned by the sandbox we just created may be stopped.
  process.kill(state.corePid, 'SIGKILL')
  await connection.closed
  connection = undefined
  await mark('gap')
  await until(
    () =>
      access(path.join(state.home, 'chat-reconnect-buffered')).then(
        () => true,
        () => false
      ),
    'offline daemon output'
  )
  const log = openSync(path.join(evidence, 'core.log'), 'a')
  const core = spawn(
    process.execPath,
    ['--import', 'tsx', 'packages/core/src/main.ts', '--host', '127.0.0.1', '--port', String(state.port)],
    {
      cwd: state.repoRoot,
      env: {
        ...sandboxEnvironment(state.home),
        CONCLAVE_PORT: String(state.port),
        CONCLAVE_HOST: '127.0.0.1',
        PATH: path.join(state.scratchDir, 'bin') + path.delimiter + process.env.PATH,
        CLAUDE_CONFIG_DIR: path.join(state.scratchDir, 'claude-config')
      },
      stdio: ['ignore', log, log],
      detached: true
    }
  )
  closeSync(log)
  core.unref()
  state.corePid = core.pid
  await writeFile(sandboxFile, JSON.stringify(state))
  await until(
    () =>
      readFile(path.join(state.home, 'core.json'), 'utf8').then(
        (text) => JSON.parse(text).pid === core.pid,
        () => false
      ),
    'restarted core'
  )
  connection = await connectRpc(state.wsUrl)
  subscribe()
  await until(
    async () =>
      (await connection.call('conversations.watchChat', { id })).items.some(
        (item) => item.kind === 'assistant' && item.text === 'before/gap/'
      ),
    'replayed middle frame'
  )
  await mark('after')
  await until(() => deltas.some((row) => row.append === 'after'), 'live delta after reattach')
  await until(
    () => items.some((item) => item.kind === 'assistant' && !item.streaming && item.text === 'before/gap/after'),
    'final chat item'
  )
  const page = await connection.call('conversations.watchChat', { id })
  assert.equal(page.items.filter((i) => i.kind === 'assistant' && i.text === 'before/gap/after').length, 1)
  assert.equal(page.items.filter((i) => i.kind === 'user' && i.text === 'verify-workflow-reconnect').length, 1)
  assert.deepEqual(await readHistory(connection, history, state.home), imported)
  const recovered = await worker.finish(connection, runs, until)
  await writeFile(
    path.join(evidence, 'reconnect.json'),
    JSON.stringify({ id, imported, recovered, deltas, items: page.items }, null, 2)
  )
  console.log('workflow-reconnect: ok · v71 history + v72 delta → v73 archive · lost PUT · exclusive board · before/gap/after · ' + evidence)
} finally {
  connection?.close()
  await worker?.close()
  await sandbox('stop', '--sandbox', sandboxFile)
}
