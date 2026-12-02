#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { sandboxEnvironment } from './fixtures/sandbox-environment.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../../..')
const REQUIRED_FEATURES = ['workflow-runs-v2', 'node-connection-test', 'workflow-completion-stage', 'workbench-stage-semantics', 'usage-analytics', 'schedules', 'conversation-archive', 'core-node-federation']
const DAEMON_PROTOCOL_VERSION = 3
const MAX_SOCKET_PATH_BYTES = 100
const START_TIMEOUT_MS = 60_000
const STOP_GRACE_MS = 3_000

function parseArgs(argv) {
  const [command, ...rest] = argv
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = rest[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next
      i++
    } else {
      flags[key] = true
    }
  }
  return { command, flags }
}

function daemonSocketPath(home) {
  const name = `daemon-v${DAEMON_PROTOCOL_VERSION}`
  const suffix = createHash('sha256').update(home).digest('hex').slice(0, 12)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\conclave-${name}-${suffix}`
  }
  const inHome = path.join(home, `${name}.sock`)
  return Buffer.byteLength(inHome) <= MAX_SOCKET_PATH_BYTES
    ? inHome
    : path.join(os.tmpdir(), `conclave-${name}-${suffix}.sock`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function probeDaemonSocket(socketPath, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath)
    let buffer = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs, () => finish({ ok: false, error: 'daemon socket timeout' }))
    socket.once('error', (err) => finish({ ok: false, error: err.message }))
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ id: 1, method: 'info', params: {} })}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      try {
        const msg = JSON.parse(buffer.slice(0, nl))
        if (msg.id === 1 && msg.result) finish({ ok: true, info: msg.result })
        else finish({ ok: false, error: msg.error ?? 'unexpected daemon reply' })
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  })
}

function queryDaemonSessions(socketPath, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath)
    let buffer = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs, () => finish({ ok: false, error: 'timeout' }))
    socket.once('error', (err) => finish({ ok: false, error: err.message }))
    socket.once('connect', () => {
      socket.write(`${JSON.stringify({ id: 1, method: 'list', params: {} })}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      try {
        const msg = JSON.parse(buffer.slice(0, nl))
        finish(msg.result ? { ok: true, sessions: msg.result.sessions ?? [] } : { ok: false, error: msg.error ?? 'error' })
      } catch (err) {
        finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    })
  })
}

async function readExpectedProtocolVersion(repoRoot) {
  const rpcFile = path.join(repoRoot, 'packages/protocol/src/rpc.ts')
  const source = await readFile(rpcFile, 'utf8')
  const match = /export\s+const\s+PROTOCOL_VERSION\s*=\s*(\d+)/.exec(source)
  if (!match) throw new Error(`Could not determine PROTOCOL_VERSION from ${rpcFile}`)
  return Number(match[1])
}

async function wsHello(wsUrl, protocolVersion) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(`system.hello timed out on ${wsUrl}`))
    }, 5000)
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(`cannot connect WebSocket ${wsUrl}`))
    })
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'system.hello', params: { protocolVersion } }))
    })
    socket.addEventListener('message', (event) => {
      let parsed
      try {
        parsed = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (parsed.id !== 1) return
      clearTimeout(timer)
      socket.close()
      if (parsed.error) reject(new Error(parsed.error.message ?? 'system.hello failed'))
      else resolve(parsed.result)
    })
  })
}

async function killPid(pid) {
  if (!isPidAlive(pid)) return { pid, stopped: false, signal: null }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return { pid, stopped: false, signal: null }
  }
  const deadline = Date.now() + STOP_GRACE_MS
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return { pid, stopped: true, signal: 'SIGTERM' }
    await new Promise((r) => setTimeout(r, 100))
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
  return { pid, stopped: true, signal: 'SIGKILL' }
}

async function writeFakeClaudeShim(scratchDir) {
  const binDir = path.join(scratchDir, 'bin')
  const configDir = path.join(scratchDir, 'claude-config')
  await mkdir(binDir, { recursive: true })
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  await writeFile(
    path.join(configDir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'fake-sandbox-oauth-token', subscriptionType: 'pro' } }, null, 2)
  )
  const shimPath = path.join(binDir, 'claude')
  const script = `#!/usr/bin/env node
import readline from 'node:readline'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'

if (process.argv.includes('--version')) {
  console.log('2.1.282 (Claude Code)')
  process.exit(0)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const sessionId = crypto.randomUUID()
let initialized = false

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

rl.on('line', (line) => {
  if (!line.trim()) return
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame.type === 'control_request') {
    const subtype = frame.request?.subtype
    if (subtype === 'initialize' && !initialized) {
      initialized = true
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: {
            commands: [],
            models: [{ value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' }]
          }
        }
      })
      emit({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-sonnet-4-6', permissionMode: 'auto' })
    } else {
      emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
    }
    return
  }
  if (frame.type === 'user') {
    const text = 'Fake Claude sandbox response.'
    if (JSON.stringify(frame.message).includes('verify-workflow-reconnect')) {
      const marker = flag => path.join(process.env.CONCLAVE_HOME, 'chat-reconnect-' + flag)
      const stream = event => emit({ type: 'stream_event', event, session_id: sessionId, parent_tool_use_id: null })
      const until = (flag, ready) => {
        const timer = setInterval(() => {
          if (!existsSync(marker(flag))) return
          clearInterval(timer)
          ready()
        }, 25)
      }
      stream({ type: 'message_start', message: { id: 'reconnect' } })
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      until('before', () => {
        stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'before/' } })
        until('gap', () => {
          stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'gap/' } })
          writeFileSync(marker('buffered'), '')
          until('after', () => {
            stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'after' } })
            setTimeout(() => {
              emit({ type: 'assistant', message: { id: 'reconnect', role: 'assistant', content: [{ type: 'text', text: 'before/gap/after' }] } })
              emit({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, session_id: sessionId })
            }, 80)
          })
        })
      })
      return
    }
    emit({
      type: 'assistant',
      uuid: 'fake-msg-' + Date.now(),
      message: { id: 'fake-msg', model: 'claude-sonnet-4-6', role: 'assistant', content: [{ type: 'text', text }] }
    })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 10,
      num_turns: 1,
      session_id: sessionId,
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 10 }
    })
  }
})
`
  await writeFile(shimPath, script, { mode: 0o755 })
  await chmod(shimPath, 0o755)
}

async function initSampleRepo(sampleRepo) {
  await mkdir(path.join(sampleRepo, '.conclave'), { recursive: true })
  await writeFile(path.join(sampleRepo, 'README.md'), '# Sample Repo\n\nConclave verification sandbox repository.\n')
  await writeFile(path.join(sampleRepo, 'index.js'), 'export function greet(name) {\n  return `hello ${name}`\n}\n')
  await writeFile(
    path.join(sampleRepo, '.conclave/project.json'),
    `${JSON.stringify({ check: "node -e \"console.log('METRIC_SCORE=100')\"" }, null, 2)}\n`
  )
  execFileSync('git', ['init'], { cwd: sampleRepo, stdio: 'ignore' })
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: sampleRepo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Conclave Sandbox'], { cwd: sampleRepo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'sandbox@conclave.local'], { cwd: sampleRepo, stdio: 'ignore' })
  execFileSync('git', ['add', '-A'], { cwd: sampleRepo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: sampleRepo, stdio: 'ignore' })
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (err) {
      lastError = err
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ''}`)
}

function processEnvironment({ home, scratchDir, fakeAgents, fakePi }) {
  const env = sandboxEnvironment(home)
  if (fakeAgents || fakePi) env.PATH = path.join(scratchDir, 'bin') + path.delimiter + (env.PATH ?? '')
  if (fakeAgents) env.CLAUDE_CONFIG_DIR = path.join(scratchDir, 'claude-config')
  return env
}

async function startCore(sandbox, outDir, env = processEnvironment(sandbox)) {
  const { repoRoot, home, port, fixtureQuota } = sandbox
  const log = openSync(path.join(outDir, 'core.log'), 'a')
  const proc = spawn(
    process.execPath,
    ['--import', 'tsx', ...(fixtureQuota ? ['--import', new URL('./fixtures/quota-responses.mjs', import.meta.url).href] : []),
      'packages/core/src/main.ts', '--host', '127.0.0.1', '--port', String(port)],
    {
      cwd: repoRoot,
      env: { ...env, CONCLAVE_HOST: '127.0.0.1', CONCLAVE_PORT: String(port) },
      detached: true,
      stdio: ['ignore', log, log]
    }
  )
  proc.unref()
  closeSync(log)
  try {
    const endpoint = await waitFor(async () => {
      if (proc.exitCode !== null) throw new Error(`core exited early (${proc.exitCode})`)
      const parsed = JSON.parse(await readFile(path.join(home, 'core.json'), 'utf8'))
      if (parsed.pid !== proc.pid || !parsed.token || parsed.port !== port) return false
      const res = await fetch(`http://127.0.0.1:${port}/conclave`, { signal: AbortSignal.timeout(1500) }).catch(() => null)
      return res?.ok ? parsed : false
    }, START_TIMEOUT_MS, 'core HTTP and core.json ready')
    return { corePid: proc.pid, token: endpoint.token }
  } catch (error) {
    if (proc.pid) await killPid(proc.pid)
    throw error
  }
}

async function cmdStart(flags) {
  const outArg = flags.out
  if (typeof outArg !== 'string' || !outArg) {
    throw new Error('Usage: sandbox.mjs start --out <evidence-dir> [--fake-agents] [--fake-pi]')
  }
  const repoRoot = typeof flags.repo === 'string' ? path.resolve(flags.repo) : DEFAULT_REPO_ROOT
  const outDir = path.resolve(outArg)
  const fakeAgents = Boolean(flags['fake-agents'])
  const fakePi = Boolean(flags['fake-pi'])
  const fixtureQuota = Boolean(flags['fixture-quota'])

  const webDist = path.join(repoRoot, 'packages/web/dist/index.html')
  const dshRuntime = path.join(repoRoot, 'packages/dsh-runtime/dist/runtime.tgz')
  if (!existsSync(webDist) || !existsSync(dshRuntime)) {
    throw new Error(
      `Missing required build artifacts (${!existsSync(webDist) ? 'packages/web/dist/index.html' : 'packages/dsh-runtime/dist/runtime.tgz'}). Run pnpm build first.`
    )
  }

  await mkdir(outDir, { recursive: true })
  const scratchDir = path.join(os.tmpdir(), 'conclave-sandbox-' + randomUUID())
  const home = path.join(scratchDir, 'home')
  const sampleRepo = path.join(scratchDir, 'sample-repo')
  await mkdir(home, { recursive: true, mode: 0o700 })
  if (typeof flags['history-fixture'] === 'string') {
    for (const file of ['conclave.db', 'credentials.json']) await copyFile(path.join(flags['history-fixture'], file), path.join(home, file))
  }
  await initSampleRepo(sampleRepo)

  const env = processEnvironment({ home, scratchDir, fakeAgents, fakePi })
  await mkdir(env.HOME, { recursive: true, mode: 0o700 })
  if (fakeAgents) await writeFakeClaudeShim(scratchDir)
  if (fakePi) {
    const binDir = path.join(scratchDir, 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFile(path.join(binDir, 'pi'), await readFile(new URL('./fixtures/fake-pi.mjs', import.meta.url)), { mode: 0o755 })
  }

  const daemonSocket = daemonSocketPath(home)
  const port = await freePort()
  const daemonLogFd = openSync(path.join(outDir, 'daemon.log'), 'a')
  let daemonProc = null
  let corePid = null
  try {
    daemonProc = spawn(process.execPath, ['--import', 'tsx', 'packages/daemon/src/main.ts'], {
      cwd: repoRoot,
      env,
      detached: true,
      stdio: ['ignore', daemonLogFd, daemonLogFd]
    })
    daemonProc.unref()
    closeSync(daemonLogFd)

    await waitFor(async () => {
      if (daemonProc.exitCode !== null) throw new Error(`daemon exited early (${daemonProc.exitCode})`)
      const res = await probeDaemonSocket(daemonSocket, 500)
      return res.ok
    }, START_TIMEOUT_MS, 'daemon socket ready')

    const started = await startCore({ home, repoRoot, port, fixtureQuota }, outDir, env)
    corePid = started.corePid
    const info = {
      scratchDir,
      home,
      sampleRepo,
      port,
      token: started.token,
      url: `http://127.0.0.1:${port}/conclave?token=${started.token}`,
      wsUrl: `ws://127.0.0.1:${port}/?token=${started.token}`,
      daemonSocket,
      daemonPid: daemonProc.pid,
      corePid,
      fakeAgents,
      fakePi,
      fixtureQuota,
      repoRoot,
      startedAt: new Date().toISOString()
    }
    await writeFile(path.join(outDir, 'sandbox.json'), `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 })
    console.log(JSON.stringify(info, null, 2))
  } catch (err) {
    try { closeSync(daemonLogFd) } catch {}
    if (corePid) await killPid(corePid)
    if (daemonProc?.pid) await killPid(daemonProc.pid)
    await rm(scratchDir, { recursive: true, force: true }).catch(() => {})
    throw err
  }
}

async function cmdResumeCore(flags) {
  if (typeof flags.sandbox !== 'string') throw new Error('Usage: sandbox.mjs resume-core --sandbox <evidence-dir>/sandbox.json')
  const file = path.resolve(flags.sandbox)
  const sandbox = JSON.parse(await readFile(file, 'utf8'))
  const scratch = path.resolve(sandbox.scratchDir)
  if (!path.basename(scratch).startsWith('conclave-sandbox-') || path.dirname(scratch) !== path.resolve(os.tmpdir()) || sandbox.home !== path.join(scratch, 'home')) {
    throw new Error('Expected an isolated sandbox descriptor')
  }
  try {
    await fetch(`http://127.0.0.1:${sandbox.port}/conclave`, { signal: AbortSignal.timeout(1500) })
    throw new Error('Existing sandbox Core port is still serving')
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw error
  }
  const daemon = await probeDaemonSocket(sandbox.daemonSocket)
  if (!daemon.ok) throw new Error('Expected a running sandbox daemon')
  const { corePid, token } = await startCore(sandbox, path.dirname(file))
  if (token !== sandbox.token) {
    await killPid(corePid)
    throw new Error('Sandbox core unexpectedly changed its token')
  }
  const updated = { ...sandbox, corePid }
  await writeFile(file, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 })
  console.log(JSON.stringify(updated, null, 2))
}

async function cmdDoctor(flags) {
  const sandboxArg = flags.sandbox
  if (typeof sandboxArg !== 'string' || !sandboxArg) {
    throw new Error('Usage: sandbox.mjs doctor --sandbox <evidence-dir>/sandbox.json')
  }
  const sandbox = JSON.parse(await readFile(path.resolve(sandboxArg), 'utf8'))
  const repoRoot = sandbox.repoRoot ?? DEFAULT_REPO_ROOT
  const daemonSocket = sandbox.daemonSocket ?? daemonSocketPath(sandbox.home)
  const expectedProtocol = await readExpectedProtocolVersion(repoRoot)

  const checks = {
    daemonPidAlive: isPidAlive(sandbox.daemonPid),
    corePidAlive: isPidAlive(sandbox.corePid),
    daemonSocket: false,
    httpRoot: false,
    wsHello: false,
    protocolVersion: null,
    expectedProtocol,
    features: [],
    missingFeatures: [...REQUIRED_FEATURES]
  }

  const sockProbe = await probeDaemonSocket(daemonSocket)
  checks.daemonSocket = sockProbe.ok

  const httpRes = await fetch(`http://127.0.0.1:${sandbox.port}/conclave`, { signal: AbortSignal.timeout(3000) }).catch(() => null)
  if (httpRes && httpRes.status === 200) {
    const html = await httpRes.text()
    checks.httpRoot = html.includes('id="root"') || html.includes("id='root'") || html.includes('#root')
  }

  try {
    const hello = await wsHello(sandbox.wsUrl, expectedProtocol)
    checks.protocolVersion = hello.protocolVersion
    checks.features = Array.isArray(hello.features) ? hello.features : []
    checks.missingFeatures = REQUIRED_FEATURES.filter((feature) => !checks.features.includes(feature))
    checks.wsHello = hello.protocolVersion === expectedProtocol && checks.missingFeatures.length === 0
  } catch (err) {
    checks.wsError = err instanceof Error ? err.message : String(err)
  }

  const healthy = checks.daemonPidAlive && checks.corePidAlive && checks.daemonSocket && checks.httpRoot && checks.wsHello
  const report = { healthy, checks }
  if (!healthy) {
    console.error(JSON.stringify(report, null, 2))
    process.exit(1)
  }
  console.log(JSON.stringify(report, null, 2))
}

async function snapshotSqlite(dbPath) {
  if (!existsSync(dbPath)) return { exists: false, tables: {} }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
    const tables = {}
    for (const entry of tableRows) {
      const name = String(entry.name)
      const quoted = `"${name.replaceAll('"', '""')}"`
      const rows = db.prepare(`SELECT * FROM ${quoted}`).all()
      tables[name] = { count: rows.length, rows }
    }
    return { exists: true, version: db.prepare('PRAGMA user_version').get().user_version, tables }
  } finally {
    db.close()
  }
}

function snapshotGitWorktrees(sampleRepo) {
  if (!existsSync(sampleRepo)) return { exists: false, porcelain: '', list: '' }
  try {
    const list = execFileSync('git', ['-C', sampleRepo, 'worktree', 'list'], { encoding: 'utf8' })
    const porcelain = execFileSync('git', ['-C', sampleRepo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' })
    const status = execFileSync('git', ['-C', sampleRepo, 'status', '--porcelain'], { encoding: 'utf8' })
    return { exists: true, list: list.trim(), porcelain: porcelain.trim(), status: status.trimEnd() }
  } catch (err) {
    return { exists: true, error: err instanceof Error ? err.message : String(err) }
  }
}

async function cmdStop(flags) {
  const sandboxArg = flags.sandbox
  if (typeof sandboxArg !== 'string' || !sandboxArg) {
    throw new Error('Usage: sandbox.mjs stop --sandbox <evidence-dir>/sandbox.json')
  }
  const sandboxPath = path.resolve(sandboxArg)
  const evidenceDir = path.dirname(sandboxPath)
  const sandbox = JSON.parse(await readFile(sandboxPath, 'utf8'))
  const daemonSocket = sandbox.daemonSocket ?? daemonSocketPath(sandbox.home)

  const daemonSessions = await queryDaemonSessions(daemonSocket, 1000).catch((err) => ({
    ok: false,
    error: err instanceof Error ? err.message : String(err)
  }))

  const coreStop = await killPid(sandbox.corePid)
  const daemonStop = await killPid(sandbox.daemonPid)

  let database
  try {
    database = await snapshotSqlite(path.join(sandbox.home, 'conclave.db'))
  } catch (err) {
    database = { error: err instanceof Error ? err.message : String(err) }
  }
  const gitWorktrees = snapshotGitWorktrees(sandbox.sampleRepo)

  const snapshot = {
    capturedAt: new Date().toISOString(),
    database,
    gitWorktrees,
    daemonSessions
  }
  await writeFile(path.join(evidenceDir, 'db-and-git-snapshot.json'), `${JSON.stringify(snapshot, null, 2)}\n`)

  const resolvedScratch = sandbox.scratchDir ? path.resolve(sandbox.scratchDir) : ''
  const tmpPrefix = `${path.resolve(os.tmpdir())}${path.sep}`
  if (resolvedScratch.startsWith(`${tmpPrefix}conclave-sandbox-`)) {
    await rm(resolvedScratch, { recursive: true, force: true })
  }

  console.log(JSON.stringify({ stopped: true, coreStop, daemonStop, snapshotPath: path.join(evidenceDir, 'db-and-git-snapshot.json'), evidenceDir }, null, 2))
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2))
  if (command === 'start') {
    await cmdStart(flags)
  } else if (command === 'resume-core') {
    await cmdResumeCore(flags)
  } else if (command === 'doctor') {
    await cmdDoctor(flags)
  } else if (command === 'stop') {
    await cmdStop(flags)
  } else {
    console.error('Usage: sandbox.mjs <start|resume-core|doctor|stop> [options]')
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
