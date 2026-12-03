#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { daemonSocketPath } from '../packages/protocol/src/node/daemon-endpoint.mjs'
import { daemonLaunch } from './daemon-launch.mjs'
import { requestDaemon } from './daemon-rpc.mjs'
import { connectLocalCore, readLocalCore } from './local-core-rpc.mjs'

const marker = 'CONCLAVE_ZERO_GCC_PTY_OK'
const here = fileURLToPath(new URL('../', import.meta.url))

async function until(get, description) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const value = await get()
    if (value) return value
    await delay(50)
  }
  throw new Error(`Timed out waiting for ${description}.`)
}

function launch(command, args, cwd, env, file) {
  const log = createWriteStream(file, { mode: 0o600 })
  const proc = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let failure
  proc.once('error', (error) => { failure = error })
  const closed = new Promise((resolve) => proc.once('close', resolve))
  proc.stdout.pipe(log, { end: false })
  proc.stderr.pipe(log, { end: false })
  return {
    pid: proc.pid,
    async stop() {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM')
      const kill = setTimeout(() => proc.kill('SIGKILL'), 4000)
      await closed
      clearTimeout(kill)
      await new Promise((resolve) => log.end(resolve))
    },
    check() {
      if (failure) throw failure
      assert(proc.exitCode === null && proc.signalCode === null, `${command} stopped before becoming ready`)
    }
  }
}

async function verifyPty(endpoint, cwd) {
  let terminal
  let output = ''
  let exit
  const rpc = await connectLocalCore(endpoint, (event, params) => {
    if (params?.sessionId !== terminal?.sessionId) return
    if (event === 'sessions.data') output += params.data
    if (event === 'sessions.exit') exit = params.exitCode
  })
  try {
    const hello = await rpc.request('system.hello', { protocolVersion: endpoint.protocolVersion })
    assert.equal(hello.protocolVersion, endpoint.protocolVersion)
    assert(hello.features.includes('rust-daemon'), 'Core must be connected to the archive Rust daemon')
    assert(hello.features.includes('native-io'), 'Core must find the archive IO sidecar')
    console.log(`[zero-gcc] Core protocol ${hello.protocolVersion}`)
    await until(async () => {
      const { daemon, pty } = await rpc.request('system.nodeHealth')
      return daemon && pty
    }, 'Core daemon and PTY health')
    terminal = await rpc.request('terminals.open', { cwd })
    assert.equal(terminal.cwd, cwd)
    const { sessionId } = terminal
    const result = await rpc.request('sessions.attach', { sessionId })
    assert.equal(result.exited, false)
    await rpc.request('sessions.resize', { sessionId, cols: 100, rows: 32 })
    await rpc.request('sessions.write', {
      sessionId,
      data: "test -t 0 && ! command -v gcc && ! command -v make && ! command -v clang && printf '\\n%s%s\\n' 'CONCLAVE_ZERO_GCC_' 'PTY_OK'; exit $?\r"
    })
    await until(() => exit !== undefined, 'PTY exit')
    assert.equal(exit, 0, 'test -t 0 and compiler-free PATH must pass')
    assert.match(output, new RegExp(`(?:^|\\r?\\n)${marker}(?:\\r?\\n|$)`))
    console.log(`[zero-gcc] ${marker} (test -t 0; gcc, make, clang unavailable; PTY exit ${exit})`)
  } finally {
    try {
      if (terminal) await rpc.request('terminals.close', { id: terminal.id })
    } finally {
      rpc.close()
    }
  }
}

export async function zeroGcc(args = process.argv.slice(2)) {
  if (args.length > 1) throw new Error('Usage: conclave zero-gcc [ARCHIVE]')
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'conclave-zero-gcc-'))
  const processes = []
  try {
    if (args[0]) execFileSync('tar', ['-xzf', path.resolve(args[0]), '-C', scratch], { stdio: 'inherit' })
    const root = args[0] ? path.join(scratch, 'conclave-node') : here
    const node = path.join(root, 'runtime/node')
    const io = path.join(root, 'runtime/conclave-io')
    await access(node, constants.X_OK).catch(() => { throw new Error('Usage: conclave zero-gcc ARCHIVE') })
    if (args[0]) console.log(`[zero-gcc] Extracted ${path.basename(args[0])} into an isolated directory`)
    await access(io, constants.X_OK)
    await assert.rejects(access(path.join(root, 'node_modules/node-pty')), { code: 'ENOENT' })
    const cwd = path.join(scratch, 'project')
    await mkdir(cwd)
    const login = path.join(scratch, 'shell')
    const loginScript = '#!/bin/sh\nexec /bin/sh\n'
    await writeFile(login, loginScript, { mode: 0o700 })
    const env = {
      CONCLAVE_HOME: path.join(scratch, 'state'),
      HOME: scratch, XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_DATA_HOME: path.join(scratch, 'data'),
      LANG: 'C.UTF-8', PATH: path.dirname(node), SHELL: login
    }
    console.log(`[zero-gcc] Archive runtime ${execFileSync(node, ['--version'], { cwd, env, encoding: 'utf8' }).trim()}`)
    const digest = JSON.parse(execFileSync(io, ['hash-file'], {
      cwd, env, encoding: 'utf8', timeout: 5000,
      input: JSON.stringify({ file: login, chunkBytes: 16, expectedSha256: createHash('sha256').update(loginScript).digest('hex') })
    }))
    assert.equal(digest.matches, true)
    assert.equal(digest.chunks.length, 2)
    console.log('[zero-gcc] IO sidecar verified SHA-256 with two chunks')
    const daemonEntry = daemonLaunch(root, env, { requireRust: true })
    assert.equal(daemonEntry.command, path.join(root, 'runtime/conclave-daemon'))
    const daemon = launch(daemonEntry.command, daemonEntry.args, root, env, path.join(scratch, 'daemon.log'))
    processes.unshift(daemon)
    const daemonInfo = await until(() => {
      daemon.check()
      return requestDaemon(daemonSocketPath(env.CONCLAVE_HOME), 'info').catch(() => null)
    }, 'daemon info')
    assert.equal(daemonInfo.pid, daemon.pid)
    assert(daemonInfo.features?.includes('rust-daemon'), 'Daemon info must identify the Rust backend')
    console.log(`[zero-gcc] Daemon info ${JSON.stringify(daemonInfo)} (archive has no node-pty)`)
    const core = launch(node, ['packages/core/dist/main.mjs', '--host', '127.0.0.1', '--port', '0'], root, {
      ...env, CONCLAVE_MCP_JS: path.join(root, 'packages/core/dist/mcp-main.mjs')
    }, path.join(scratch, 'core.log'))
    processes.unshift(core)
    const endpoint = await until(() => {
      core.check()
      return readLocalCore(env.CONCLAVE_HOME).catch(() => null)
    }, 'Core endpoint')
    const health = await fetch(`${endpoint.url}/health`, { headers: { Authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(5000) })
    assert.equal(health.status, 200)
    assert.equal((await health.json()).ok, true)
    console.log(`[zero-gcc] GET /health ${health.status} {"ok":true}`)
    const web = await fetch(`${endpoint.url}/conclave`, { signal: AbortSignal.timeout(5000) })
    assert.equal(web.status, 200)
    assert.match(await web.text(), /id="root"/)
    console.log('[zero-gcc] GET /conclave 200 (bundled Web entrypoint)')
    await verifyPty(endpoint, cwd)
  } catch (error) {
    for (const file of ['core.log', 'daemon.log']) {
      const log = await readFile(path.join(scratch, file), 'utf8').catch(() => '')
      if (log) console.error(log.replace(/token=[^&\s]+/g, 'token=<redacted>'))
    }
    throw error
  } finally {
    for (const proc of processes) await proc.stop()
    await rm(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await zeroGcc()
