#!/usr/bin/env node
// A headless check that this checkout boots and answers: an isolated core and daemon with their own home and port,
// with no external agent. It is the gate that catches a change which compiles and passes unit
// tests but cannot start — the failure mode a self-evolution loop produces most often.
//
//   pnpm self:smoke            (node --import tsx scripts/self-smoke.mjs)
//   --keep                     leave the temp home and the core log for debugging
//   --repo <path>              the checkout to start (default: this repository)
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '../packages/protocol/src/index.ts'
import { daemonSocketPath } from '../packages/protocol/src/node/daemon-endpoint.mjs'
import { resolveNativeBinary } from '../packages/protocol/src/node/native-binary.mjs'

import { sandboxEnvironment } from '../.agents/skills/verify-conclave/scripts/fixtures/sandbox-environment.mjs'
import { daemonLaunch } from './daemon-launch.mjs'
import { requestDaemon } from './daemon-rpc.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const REQUIRED_FEATURES = ['node-connection-test', 'usage-analytics', 'schedules', 'conversation-archive', 'core-node-federation', 'node-agent-cli-maintenance', 'core-node-endpoints', 'remote-node-workspace', 'remote-file-preview', 'session-retention', 'line-bridge', 'line-bridge-options', 'agent-compatibility', 'antigravity-client-bypass', 'context-receipt', 'conversation-git-anchors']
const START_TIMEOUT_MS = 90_000

const args = process.argv.slice(2)
const keep = args.includes('--keep')
const repoIndex = args.indexOf('--repo')
const repo = repoIndex >= 0 ? path.resolve(args[repoIndex + 1] ?? ROOT) : ROOT

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const pending = new Map()
    let next = 0
    const call = (method, params = {}) => new Promise((done, fail) => {
      const id = ++next
      pending.set(id, { done, fail })
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.error) waiter.fail(new Error(`${message.error.message}${message.error.data?.reason ? ` (${message.error.data.reason})` : ''}`))
      else waiter.done(message.result)
    })
    socket.addEventListener('error', () => reject(new Error(`cannot reach ${url}`)))
    socket.addEventListener('open', () => resolve({ call, close: () => socket.close() }))
  })
}

async function serving(port) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/conclave`, { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    return false
  }
}

async function main() {
  const daemonEntry = daemonLaunch(repo, process.env, { requireRust: process.env.CONCLAVE_REQUIRE_RUST === '1' })
  const port = await freePort()
  const home = await mkdtemp(path.join(os.tmpdir(), 'conclave-self-smoke-'))
  const output = []
  const env = { ...sandboxEnvironment(home), CONCLAVE_PORT: String(port), CONCLAVE_HOST: '127.0.0.1' }
  await mkdir(env.HOME, { recursive: true, mode: 0o700 })
  const children = []
  const launch = (command, commandArgs) => {
    const proc = spawn(command, commandArgs, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const child = { proc, error: null, closed: new Promise(resolve => proc.once('close', resolve)) }
    proc.once('error', error => { child.error = error })
    proc.stdout.on('data', data => output.push(String(data)))
    proc.stderr.on('data', data => output.push(String(data)))
    children.unshift(child)
    return child
  }
  const ready = async (child, probe, label) => {
    const { proc } = child
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (child.error) throw child.error
      if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`${label} exited with ${proc.signalCode ?? proc.exitCode}`)
      const value = await probe()
      if (value) return value
      await delay(200)
    }
    throw new Error(`${label} did not start within ${START_TIMEOUT_MS / 1000}s`)
  }
  let socket = null
  try {
    const daemon = launch(daemonEntry.command, daemonEntry.args)
    const info = await ready(daemon, () => requestDaemon(daemonSocketPath(home), 'info').catch(() => null), 'daemon')
    const rust = daemonEntry.backend === 'rust'
    if (info.pid !== daemon.proc.pid || Boolean(info.features?.includes('rust-daemon')) !== rust) throw new Error('unexpected daemon info')
    const core = launch(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(port), '--host', '127.0.0.1'])
    await ready(core, () => serving(port), 'core')

    const endpoint = JSON.parse(await readFile(path.join(home, 'core.json'), 'utf8'))
    socket = await connect(`ws://127.0.0.1:${endpoint.port}/?token=${endpoint.token}`)
    const { call } = socket
    const hello = await call('system.hello', { protocolVersion: PROTOCOL_VERSION })
    if (hello.protocolVersion !== PROTOCOL_VERSION) throw new Error(`protocol ${hello.protocolVersion}, expected ${PROTOCOL_VERSION}`)
    assert.ok(!hello.features.includes('model-providers'))
    assert.ok(!hello.features.includes('routines'))
    await assert.rejects(call('routines.create', {}), /unknown method routines.create/)
    const missing = REQUIRED_FEATURES.filter((feature) => !hello.features.includes(feature))
    if (missing.length > 0) throw new Error(`features missing: ${missing.join(', ')}`)
    if (hello.features.includes('rust-daemon') !== rust) throw new Error('unexpected rust-daemon feature')
    if (hello.features.includes('native-io') !== Boolean(resolveNativeBinary('conclave-io', env, repo))) throw new Error('unexpected native-io feature')

    const dir = path.join(home, 'line-workspace')
    const entryFile = 'entry.md'
    await mkdir(dir)
    await assert.rejects(call('conversations.create', { agent: 'claude', projectPaths: [dir], worktree: true, deferStart: true }), /Choose a Git checkout.*\(worktree-not-git\)$/)
    assert.deepEqual(await call('conversations.list'), [])
    await writeFile(path.join(dir, entryFile), '# Smoke entry\n')
    const entry = { dir, entryFile, referencePaths: [dir], peerCliEnabled: false, origin: { source: 'smoke', externalId: 'line-smoke' } }
    const url = `http://127.0.0.1:${endpoint.port}/api/lines`
    const body = JSON.stringify(entry)
    if ((await fetch(url, { method: 'POST', body })).status !== 401) throw new Error('line entry accepted an unauthenticated request')
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${endpoint.token}` }, body })
    if (response.status !== 201) throw new Error(`line entry returned HTTP ${response.status}`)
    const { conversation: line } = await response.json()
    if (line.draftText !== entryFile || line.initialMessage || line.sessionId) throw new Error('line entry lost the unsent file reference')
    assert.equal(await call('conversations.contextReceipt', { id: line.id }), null)
    const duplicate = await call('lines.create', entry)
    if (!duplicate.deduplicated || duplicate.conversation.id !== line.id) throw new Error('line entry duplicated across HTTP and RPC')
    const index = await call('lines.index', { id: line.id })
    assert.deepEqual(line.referencePaths, [dir])
    assert.deepEqual(index.usage, { inputTokens: 0, outputTokens: 0, totalTokens: 0, turns: 0, contextUsedTokens: null, contextWindowTokens: null })
    if (await readFile(index.indexPath, 'utf8') !== index.content) throw new Error('line index was not written')
    await call('conversations.setPeerCli', { id: line.id, enabled: true })
    if (!(await call('conversations.get', { id: line.id })).peerCliEnabled) throw new Error('line peer CLI setting was not stored')

    const space = (await call('workbenchesV2.list', {})).find(row => row.id === 'default')
    assert.equal(space.id, 'default')
    for (const [method, params, reason] of [
      ['modelProviders.list', {}, 'model-providers-retired'],
      ['savedViews.list', { spaceId: space.id }, 'saved-views-retired'],
      ['workspace.paneState', { spaceId: space.id, tabId: 'smoke' }, 'workspace-panes-retired'],
      ['toolkits.list', { spaceId: space.id, tabId: 'smoke' }, 'workspace-toolkits-retired'],
      ['deliveries.targets', { spaceId: space.id }, 'delivery-ledger-retired'],
      ['intake.list', { spaceId: space.id }, 'assembly-hub-retired'],
      ['workspace.activity', { spaceId: space.id }, 'workspace-activity-retired'],
      ['runs.list', { spaceId: space.id }, 'workflow-runs-retired'],
      ['triggers.save', { spaceId: space.id, name: 'Smoke daily', workflowId: 'smoke',
        source: { kind: 'schedule', schedule: { kind: 'daily', time: '09:00' } } }, 'workflow-runs-retired'],
      ['triggers.fire', { id: line.id, eventId: 'smoke' }, 'workflow-runs-retired'],
      ['peer.messages', { runId: line.id }, 'peer-bus-retired']
    ]) {
      await assert.rejects(call(method, params), new RegExp(`\\(${reason}\\)$`))
    }
    const oldIntake = new URL(`/api/intake/${line.id}`, url)
    assert.equal((await fetch(oldIntake, { method: 'POST', headers: { Authorization: `Bearer ${endpoint.token}` }, body })).status, 404)
    if (!(await call('nodes.list')).some(node => node.id === 'local')) throw new Error('local node missing')
    const health = await fetch(`http://127.0.0.1:${endpoint.port}/health`, { headers: { Authorization: `Bearer ${endpoint.token}` } })
    if (!health.ok || !(await health.json()).ok) throw new Error('Core health check failed')
    const nodeHealth = await call('system.nodeHealth')
    if (!nodeHealth.daemon || !nodeHealth.pty) throw new Error('daemon PTY check failed')
    const checkedNode = await call('nodes.testConnection', { id: 'local' })
    const storedNode = await call('nodes.get', { id: 'local' })
    if (checkedNode.status !== 'online' || checkedNode.lastSeenAt == null || storedNode.lastSeenAt !== checkedNode.lastSeenAt)
      throw new Error('local node connectivity check failed')

    const secondSpace = { ...space, id: 'smoke-secondary', name: 'Smoke secondary' }
    await call('workbenchesV2.save', secondSpace)
    const terminal = await call('terminals.open', { nodeId: 'local', spaceId: secondSpace.id, cwd: home })
    const [defaultTerminals, secondTerminals] = await Promise.all([
      call('terminals.list', { spaceId: space.id }), call('terminals.list', { spaceId: secondSpace.id })
    ])
    assert.ok(secondTerminals.some(row => row.id === terminal.id))
    assert.ok(!defaultTerminals.some(row => row.id === terminal.id))
    await call('terminals.close', { id: terminal.id })
    const scheduled = await call('schedules.create', { target: { kind: 'conversation', conversationId: line.id, text: 'Once' },
      notBefore: Date.now() + 3600000 })
    assert.equal(scheduled.status, 'waiting')
    assert.equal((await call('schedules.cancel', { id: scheduled.id })).status, 'cancelled')
    for (const method of ['schedules.list', 'usage.list', 'conversations.list']) await call(method, {})
    console.log(`self-smoke: ok · protocol ${hello.protocolVersion} · ${hello.features.length} features · ${daemonEntry.backend} daemon · deduplicated Line entry · explicit v19 rejections · node health · space-scoped PTY`)
    return 0
  } catch (error) {
    console.error(`self-smoke: failed · ${error instanceof Error ? error.message : String(error)}`)
    console.error(output.join('').split('\n').slice(-25).join('\n'))
    return 1
  } finally {
    socket?.close()
    for (const { proc, closed } of children) {
      proc.kill('SIGTERM')
      const kill = setTimeout(() => proc.kill('SIGKILL'), 5000)
      await closed
      clearTimeout(kill)
    }
    if (keep) console.error(`self-smoke: kept ${home}`)
    else await rm(home, { recursive: true, force: true })
  }
}

process.exit(await main())
