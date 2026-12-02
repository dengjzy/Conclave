#!/usr/bin/env node
// A headless check that this checkout boots and answers: an isolated core and daemon with their own home and port,
// with no external agent. It is the gate that catches a change which compiles and passes unit
// tests but cannot start — the failure mode a self-evolution loop produces most often.
//
//   pnpm self:smoke            (node --import tsx scripts/self-smoke.mjs)
//   --keep                     leave the temp home and the core log for debugging
//   --repo <path>              the checkout to start (default: this repository)
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION } from '../packages/protocol/src/index.ts'

import { sandboxEnvironment } from '../.agents/skills/verify-conclave/scripts/fixtures/sandbox-environment.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const REQUIRED_FEATURES = ['workflow-runs-v2', 'node-connection-test', 'workflow-completion-stage', 'workbench-stage-semantics', 'usage-analytics', 'schedules', 'conversation-archive', 'core-node-federation']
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
  const port = await freePort()
  const home = await mkdtemp(path.join(os.tmpdir(), 'conclave-self-smoke-'))
  const output = []
  const env = { ...sandboxEnvironment(home), CONCLAVE_PORT: String(port), CONCLAVE_HOST: '127.0.0.1' }
  await mkdir(env.HOME, { recursive: true, mode: 0o700 })
  const daemon = spawn(process.execPath, ['--import', 'tsx', 'packages/daemon/src/main.ts'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  daemon.stdout.on('data', data => output.push(String(data)))
  daemon.stderr.on('data', data => output.push(String(data)))
  const child = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts', '--port', String(port), '--host', '127.0.0.1'], {
    cwd: repo,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', (data) => output.push(String(data)))
  child.stderr.on('data', (data) => output.push(String(data)))
  const stop = async (proc) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return
    const exited = new Promise(resolve => proc.once('exit', resolve))
    proc.kill('SIGTERM')
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))])
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL')
      await exited
    }
  }
  let socket = null
  try {
    const started = await Promise.race([
      (async () => {
        while (!(await serving(port))) {
          if (child.exitCode !== null) throw new Error(`core exited with ${child.exitCode}`)
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
        return true
      })(),
      new Promise((resolve) => setTimeout(() => resolve(false), START_TIMEOUT_MS))
    ])
    if (!started) throw new Error(`core did not serve within ${START_TIMEOUT_MS / 1000}s`)

    const endpoint = JSON.parse(await readFile(path.join(home, 'core.json'), 'utf8'))
    socket = await connect(`ws://127.0.0.1:${endpoint.port}/?token=${endpoint.token}`)
    const { call } = socket
    const hello = await call('system.hello', { protocolVersion: PROTOCOL_VERSION })
    if (hello.protocolVersion !== PROTOCOL_VERSION) throw new Error(`protocol ${hello.protocolVersion}, expected ${PROTOCOL_VERSION}`)
    const missing = REQUIRED_FEATURES.filter((feature) => !hello.features.includes(feature))
    if (missing.length > 0) throw new Error(`features missing: ${missing.join(', ')}`)

    const space = (await call('workbenchesV2.list', {})).find(row => row.id === 'default')
    const stages = space.stages.map(stage => stage.key === 'done' ? { ...stage, semantic: 'done' } : stage)
    await call('workbenchesV2.save', { ...space, stages })
    const storedSpace = (await call('workbenchesV2.list', {})).find(row => row.id === 'default')
    if (!storedSpace.stages.some(stage => stage.key === 'done' && stage.semantic === 'done')) throw new Error('stage semantic missing')
    const matter = await call('matters.save', { title: 'Protocol smoke', spaceId: 'default', stage: 'open' })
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
    console.log(`self-smoke: ok · protocol ${hello.protocolVersion} · ${hello.features.length} features · idempotent run · approved gate · completed matter`)
    return 0
  } catch (error) {
    console.error(`self-smoke: failed · ${error instanceof Error ? error.message : String(error)}`)
    console.error(output.join('').split('\n').slice(-25).join('\n'))
    return 1
  } finally {
    socket?.close()
    await stop(child)
    await stop(daemon)
    if (keep) console.error(`self-smoke: kept ${home} and its core log (pid ${child.pid})`)
    else await rm(home, { recursive: true, force: true })
  }
}

process.exit(await main())
