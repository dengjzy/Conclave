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
const REQUIRED_FEATURES = ['workflow-runs-v2', 'node-connection-test', 'workflow-completion-stage', 'workbench-stage-semantics', 'usage-analytics', 'schedules', 'conversation-archive', 'core-node-federation', 'workspace-activity', 'workbench-saved-views', 'workspace-panes', 'workspace-toolkits', 'delivery-ledger', 'assembly-hub', 'session-retention', 'line-bridge']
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
    const missing = REQUIRED_FEATURES.filter((feature) => !hello.features.includes(feature))
    if (missing.length > 0) throw new Error(`features missing: ${missing.join(', ')}`)
    if (hello.features.includes('rust-daemon') !== rust) throw new Error('unexpected rust-daemon feature')
    if (hello.features.includes('native-io') !== Boolean(resolveNativeBinary('conclave-io', env, repo))) throw new Error('unexpected native-io feature')

    const dir = path.join(home, 'line-workspace')
    const entryFile = 'entry.md'
    await mkdir(dir)
    await writeFile(path.join(dir, entryFile), '# Smoke entry\n')
    const entry = { dir, entryFile, origin: { source: 'smoke', externalId: 'line-smoke' } }
    const url = `http://127.0.0.1:${endpoint.port}/api/lines`
    const body = JSON.stringify(entry)
    if ((await fetch(url, { method: 'POST', body })).status !== 401) throw new Error('line entry accepted an unauthenticated request')
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${endpoint.token}` }, body })
    if (response.status !== 201) throw new Error(`line entry returned HTTP ${response.status}`)
    const { conversation: line } = await response.json()
    if (line.draftText !== entryFile || line.initialMessage || line.sessionId) throw new Error('line entry lost the unsent file reference')
    const duplicate = await call('lines.create', entry)
    if (!duplicate.deduplicated || duplicate.conversation.id !== line.id) throw new Error('line entry duplicated across HTTP and RPC')
    const index = await call('lines.index', { id: line.id })
    if (await readFile(index.indexPath, 'utf8') !== index.content) throw new Error('line index was not written')
    await call('conversations.setPeerCli', { id: line.id, enabled: true })
    if (!(await call('conversations.get', { id: line.id })).peerCliEnabled) throw new Error('line peer CLI setting was not stored')

    const space = (await call('workbenchesV2.list', {})).find(row => row.id === 'default')
    const stages = space.stages.map(stage => stage.key === 'done' ? { ...stage, semantic: 'done' } : stage)
    await call('workbenchesV2.save', { ...space, stages })
    const storedSpace = (await call('workbenchesV2.list', {})).find(row => row.id === 'default')
    if (!storedSpace.stages.some(stage => stage.key === 'done' && stage.semantic === 'done')) throw new Error('stage semantic missing')
    const matter = await call('matters.save', { title: 'Protocol smoke', spaceId: 'default', stage: 'open' })
    const views = await call('savedViews.list', { spaceId: matter.spaceId })
    const seed = views.find(view => view.query.dataset === 'matters' && view.count === 1)
    if (!seed) throw new Error('saved workbench defaults or matter counts missing')
    const recipe = await call('launchRecipes.save', { spaceId: matter.spaceId, expectedRevision: 0, name: 'Smoke recipe', preferredLayout: 'room' })
    const draft = { spaceId: matter.spaceId, query: seed.query, layout: seed.layout, slots: seed.slots, launchRecipeId: recipe.id }
    const view = await call('savedViews.save', { ...draft, name: 'Smoke view', expectedRevision: 0 })
    const preview = await call('savedViews.preview', draft)
    if (view.revision !== 1 || preview.count !== 1 || preview.rows[0]?.matterId !== matter.id) throw new Error('saved view query lost the matter')
    await call('savedViews.delete', { spaceId: matter.spaceId, id: view.id, expectedRevision: view.revision })
    await call('launchRecipes.delete', { spaceId: matter.spaceId, id: recipe.id, expectedRevision: recipe.revision })
    const definition = await call('workflows.save', {
      id: 'smoke-gate', spaceId: 'default', name: 'Smoke approval', onSuccessStage: 'done',
      steps: [{ key: 'approve', title: 'Approve', kind: 'gate', gate: { prompt: 'Ready?' } }]
    })
    const request = { spaceId: matter.spaceId, matterId: matter.id, requestId: 'smoke', workflowId: definition.id }
    const workflowRun = await call('runs.start', request)
    if ((await call('runs.start', request)).id !== workflowRun.id) throw new Error('runs.start duplicated a request')
    const steps = await call('runs.steps', { runId: workflowRun.id })
    if (steps.length !== 1 || steps[0].stepKey !== 'approve') throw new Error('approval step missing')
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
    const isolatedViews = await call('savedViews.list', { spaceId: secondSpace.id })
    if (!isolatedViews.length || isolatedViews.some(row => row.count !== 0 || row.spaceId !== secondSpace.id)) throw new Error('saved workbench views crossed spaces')
    const terminal = await call('terminals.open', { nodeId: 'local', spaceId: secondSpace.id, cwd: home })
    const [homeActivity, secondActivity, delivery, defaultTerminals] = await Promise.all([
      call('workspace.activity', { spaceId: matter.spaceId }),
      call('workspace.activity', { spaceId: secondSpace.id }),
      call('workspace.delivery', { spaceId: matter.spaceId }),
      call('terminals.list', { spaceId: matter.spaceId })
    ])
    if (homeActivity.runningCount !== 1 || secondActivity.runningCount !== 1 || homeActivity.terminals.length !== 0 ||
        secondActivity.terminals[0]?.id !== terminal.id || defaultTerminals.some(row => row.id === terminal.id))
      throw new Error('terminal activity was missing or crossed a space boundary')
    if (delivery.artifacts.length || delivery.commits.length) throw new Error('delivery should start empty')
    await call('terminals.close', { id: terminal.id })

    const until = async (status) => {
      for (let i = 0; i < 200; i++) {
        if ((await call('runs.get', { id: workflowRun.id })).status === status) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      throw new Error('run did not reach ' + status)
    }
    await until('waiting_human')
    await call('runs.approve', { stepRunId: steps[0].id })
    await until('succeeded')
    if ((await call('matters.get', { id: matter.id })).stage !== 'done') throw new Error('successful workflow did not advance its matter')
    for (const method of ['schedules.list', 'usage.list', 'conversations.list']) await call(method, {})
    console.log(`self-smoke: ok · protocol ${hello.protocolVersion} · ${hello.features.length} features · ${daemonEntry.backend} daemon · idempotent run · approved gate · completed matter · space-scoped activity and delivery`)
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
