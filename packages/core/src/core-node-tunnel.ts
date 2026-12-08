import { spawn, type SpawnOptions } from 'node:child_process'
import { connect } from 'node:net'
import type { Readable } from 'node:stream'
import type { Node, NodeTransport, NodeTunnelState } from '@conclave/protocol'
import { coreUrls, isCoreNode } from './core-node-endpoints'

export type CoreSshTarget = NonNullable<Extract<NodeTransport, { kind: 'core' }>['sshTarget']>
export type TunnelSnapshot = { tunnelState: NodeTunnelState; tunnelError?: string }

const errorLimit = 400
const startupMs = 10_000
const retryDelays = [1_500, 3_000, 6_000, 15_000]

export function loopbackTunnelPort(urls: readonly string[]): number | null {
  for (const value of urls) {
    const url = URL.parse(value)
    if (!url || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) continue
    if (url.port) {
      const port = Number(url.port)
      if (port >= 1 && port <= 65_535) return port
    } else if (url.protocol === 'http:' || url.protocol === 'ws:') return 80
    else if (url.protocol === 'https:' || url.protocol === 'wss:') return 443
  }
  return null
}

export function sshTunnelArgs(localPort: number, sshTarget: CoreSshTarget): string[] {
  const { host, user, port, identityFile, remotePort } = sshTarget
  if (/[\s\p{Cc}]/u.test(host) || (user && /[\s\p{Cc}]/u.test(user))) {
    throw new Error('SSH host and user must not contain whitespace or control characters')
  }
  return [
    '-N', '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    ...(port ? ['-p', String(port)] : []),
    ...(identityFile ? ['-i', identityFile] : []),
    '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort ?? 43551}`,
    '--', user ? `${user}@${host}` : host
  ]
}

type TunnelProcess = {
  stderr: Readable | null
  once(event: 'exit' | 'close', listener: () => void): void
  on(event: 'error', listener: (error: Error) => void): void
  kill(signal: NodeJS.Signals): boolean
}

type TunnelOptions = {
  onChange?: (nodeId: string) => void
  spawnProcess?: (command: string, args: readonly string[], options: SpawnOptions) => TunnelProcess
  probePort?: (port: number) => Promise<boolean>
  backoffMs?: readonly number[]
}

type TunnelConfig = { localPort: number; args: string[] }

type TunnelEntry = {
  signature: string
  config?: TunnelConfig
  snapshot: TunnelSnapshot
  waiters: Set<() => void>
  child?: { process: TunnelProcess; exited: Promise<void>; running: boolean }
  exiting?: Promise<void>
  checking?: Promise<void>
  retryTimer?: NodeJS.Timeout
  childTimer?: NodeJS.Timeout
  retryAttempt: number
}

function probeLoopbackPort(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 400 })
    const finish = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

export class CoreNodeTunnelSupervisor {
  private readonly entries = new Map<string, TunnelEntry>()
  private readonly spawnProcess: NonNullable<TunnelOptions['spawnProcess']>
  private readonly probePort: NonNullable<TunnelOptions['probePort']>
  private readonly backoffMs: readonly number[]

  constructor(private readonly options: TunnelOptions = {}) {
    this.spawnProcess = options.spawnProcess ?? spawn
    this.probePort = options.probePort ?? probeLoopbackPort
    this.backoffMs = options.backoffMs?.length ? options.backoffMs : retryDelays
  }

  status(nodeId: string): TunnelSnapshot | undefined {
    return this.entries.get(nodeId)?.snapshot
  }

  sync(node: Node): void {
    if (!isCoreNode(node) || !node.transport.sshTarget?.manageTunnel) {
      this.stop(node.id)
      return
    }

    const { sshTarget } = node.transport
    const localPort = loopbackTunnelPort(coreUrls(node))
    const { host, user, port, identityFile, remotePort, remoteHome } = sshTarget
    const signature = JSON.stringify([localPort, host, user, port, identityFile, remotePort, remoteHome])
    const previous = this.entries.get(node.id)
    if (previous?.signature === signature) return
    const exiting = previous?.config?.localPort === localPort ? previous.child?.exited ?? previous.exiting : undefined
    this.stop(node.id)

    const entry: TunnelEntry = { signature, snapshot: { tunnelState: 'connecting' }, waiters: new Set(), retryAttempt: 0, exiting }
    if (localPort === null) {
      entry.snapshot = { tunnelState: 'error', tunnelError: 'Managed SSH tunnel requires a loopback URL (e.g. http://127.0.0.1:43552)' }
    } else {
      try { entry.config = { localPort, args: sshTunnelArgs(localPort, sshTarget) } }
      catch (error) { entry.snapshot = { tunnelState: 'error', tunnelError: this.errorText(error) } }
    }
    this.entries.set(node.id, entry)
    this.options.onChange?.(node.id)
    if (entry.config) void this.checkListener(node.id, entry, entry.config)
  }

  async ensure(node: Node, waitMs = 2_000): Promise<void> {
    this.sync(node)
    const entry = this.entries.get(node.id)
    if (!entry) return
    const checkingExternal = entry.snapshot.tunnelState === 'active' && !entry.child && entry.checking
    if (entry.snapshot.tunnelState !== 'connecting' && !checkingExternal) return
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer)
        entry.waiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, waitMs)
      timer.unref()
      entry.waiters.add(finish)
    })
  }

  async refresh(node: Node): Promise<void> {
    this.sync(node)
    const entry = this.entries.get(node.id)
    if (entry?.checking) await entry.checking
    else if (entry?.config && entry.snapshot.tunnelState === 'active' && !entry.child) {
      await this.checkListener(node.id, entry, entry.config)
    }
  }

  stop(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    this.entries.delete(nodeId)
    clearTimeout(entry.retryTimer)
    clearTimeout(entry.childTimer)
    if (entry.child?.running) entry.child.process.kill('SIGTERM')
    for (const finish of entry.waiters) finish()
    this.options.onChange?.(nodeId)
  }

  stopAll(): void {
    for (const nodeId of this.entries.keys()) this.stop(nodeId)
  }

  private async isListening(port: number): Promise<boolean> {
    try { return await this.probePort(port) }
    catch { return false }
  }

  private checkListener(nodeId: string, entry: TunnelEntry, config: TunnelConfig): Promise<void> {
    entry.checking ??= (async () => {
      // A replaced child may still hold the port until SIGTERM takes effect.
      if (entry.exiting) await entry.exiting
      entry.exiting = undefined
      if (this.entries.get(nodeId) !== entry) return
      const listening = await this.isListening(config.localPort)
      if (this.entries.get(nodeId) !== entry) return
      if (listening) this.markActive(nodeId, entry)
      else this.start(nodeId, entry, config)
    })().finally(() => { entry.checking = undefined })
    return entry.checking
  }

  private start(nodeId: string, entry: TunnelEntry, config: TunnelConfig): void {
    this.update(nodeId, entry, { tunnelState: 'connecting' })
    if (this.entries.get(nodeId) !== entry) return

    let child: TunnelProcess
    try {
      child = this.spawnProcess('ssh', config.args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    } catch (error) {
      this.retry(nodeId, entry, config, this.errorText(error))
      return
    }

    let stderr = ''
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk.slice(0, errorLimit - stderr.length)
    })
    const failed = (error?: string) => {
      if (this.entries.get(nodeId) !== entry || entry.child?.process !== child) return
      entry.child = undefined
      clearTimeout(entry.childTimer)
      const message = stderr.trim()
      const rejected = /permission denied|authentication failed|host key verification failed|remote host identification has changed|could not resolve hostname/i.test(message)
      this.retry(nodeId, entry, config, rejected ? message : error)
    }
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => {
        resolve()
        if (this.entries.get(nodeId) !== entry || entry.child?.process !== child) return
        entry.child.running = false
        clearTimeout(entry.childTimer)
        // Stderr can drain after exit. A subprocess holding the pipe must not block retries.
        entry.childTimer = setTimeout(failed, 400)
        entry.childTimer.unref()
      })
      child.once('close', () => {
        resolve()
        failed()
      })
      child.on('error', error => {
        resolve()
        failed(error.message.slice(0, errorLimit))
      })
    })
    entry.child = { process: child, exited, running: true }
    void this.pollForward(nodeId, entry, config, child, Date.now() + startupMs)
  }

  private async pollForward(nodeId: string, entry: TunnelEntry, config: TunnelConfig, child: TunnelProcess, deadline: number): Promise<void> {
    const listening = await this.isListening(config.localPort)
    if (this.entries.get(nodeId) !== entry || entry.child?.process !== child || !entry.child.running) return
    if (listening) this.markActive(nodeId, entry)
    else if (Date.now() >= deadline) child.kill('SIGTERM')
    else {
      entry.childTimer = setTimeout(() => { void this.pollForward(nodeId, entry, config, child, deadline) }, 100)
      entry.childTimer.unref()
    }
  }

  private retry(nodeId: string, entry: TunnelEntry, config: TunnelConfig, tunnelError?: string): void {
    this.update(nodeId, entry, tunnelError ? { tunnelState: 'error', tunnelError } : { tunnelState: 'reconnecting' })
    if (this.entries.get(nodeId) !== entry) return
    const delay = this.backoffMs[Math.min(entry.retryAttempt, this.backoffMs.length - 1)]
    entry.retryAttempt++
    entry.retryTimer = setTimeout(() => { void this.checkListener(nodeId, entry, config) }, delay)
    entry.retryTimer.unref()
  }

  private markActive(nodeId: string, entry: TunnelEntry): void {
    entry.retryAttempt = 0
    this.update(nodeId, entry, { tunnelState: 'active' })
  }

  private update(nodeId: string, entry: TunnelEntry, snapshot: TunnelSnapshot): void {
    if (snapshot.tunnelState !== 'connecting') for (const finish of entry.waiters) finish()
    if (entry.snapshot.tunnelState === snapshot.tunnelState && entry.snapshot.tunnelError === snapshot.tunnelError) return
    entry.snapshot = snapshot
    this.options.onChange?.(nodeId)
  }

  private errorText(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, errorLimit)
  }
}
