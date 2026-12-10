import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { conclavePaths, resolveNativeBinary } from '@conclave/protocol/node'
import { DaemonClient } from './daemon-client'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
export type DaemonBackend = 'typescript' | 'rust'

function nativeBinary() {
  return resolveNativeBinary('conclave-daemon', { ...process.env, CONCLAVE_DAEMON_BACKEND: undefined }, ROOT)
}

export function daemonBackends(): DaemonBackend[] {
  if (nativeBinary()) return ['typescript', 'rust']
  if (process.env.CONCLAVE_REQUIRE_RUST === '1') throw new Error('Build the Rust daemon before running the wire contract')
  return ['typescript']
}

export function launchDaemon(backend: DaemonBackend, home: string, env?: NodeJS.ProcessEnv, args: string[] = []) {
  const launch = backend === 'rust' ? nativeBinary() : process.execPath
  if (!launch) throw new Error('Rust daemon binary required')
  const source = ['--import', 'tsx', path.join(ROOT, 'packages/daemon/src/main.ts')]
  const child = spawn(launch, [...(backend === 'typescript' ? source : []), ...args], {
    cwd: ROOT, env: { ...process.env, ...env, CONCLAVE_HOME: home }, stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
  const ended = new Promise<number | null>(resolve => {
    child.once('close', resolve)
    child.once('error', error => { output += `${error.message}\n`; resolve(-1) })
  })
  return { child, ended, output: () => output }
}

export async function connectDaemon(socketPath: string, timeout = 6000): Promise<DaemonClient> {
  const client = new DaemonClient(socketPath)
  let timer: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Daemon did not connect at ${socketPath}`)), timeout)
      client.onConnect(resolve)
      client.start()
    })
    return client
  } catch (error) {
    client.stop()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function startDaemon(backend: DaemonBackend, options: { env?: NodeJS.ProcessEnv; home?: string } = {}) {
  const home = options.home ?? await mkdtemp(path.join(os.tmpdir(), 'conclave-daemon-wire-'))
  const socketPath = conclavePaths(home).daemonSocket
  const instance = launchDaemon(backend, home, options.env)
  const clients: DaemonClient[] = []
  async function connect(): Promise<DaemonClient> {
    const client = await connectDaemon(socketPath)
    clients.push(client)
    return client
  }
  async function close() {
    clients.forEach(client => client.stop())
    if (instance.child.exitCode === null && instance.child.signalCode === null) instance.child.kill('SIGTERM')
    if (!await Promise.race([instance.ended.then(() => true), delay(2000, false, { ref: false })])) {
      instance.child.kill('SIGKILL')
      await instance.ended
    }
    // Windows can still hold the working directory briefly after a PTY child exits.
    if (!options.home) await rm(home, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 100 })
  }
  try {
    await Promise.race([
      connect(),
      instance.ended.then(() => { throw new Error(`Daemon ended before accepting connections: ${instance.output()}`) })
    ])
    return { ...instance, home, socketPath, connect, close, client: clients[0]! }
  } catch (error) {
    await close()
    throw error
  }
}
