import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, RpcFrame, rpcSchemas, type RpcMethod, type RpcResult } from '@conclave/protocol'
import { Rejection } from './rejection'

export type RequiredFeature = { feature: string; rejection: Rejection }

type Notification = Extract<RpcFrame, { method: string; params: unknown; id?: never }>
type Pending = { resolve: (data: unknown) => void; reject: (error: Rejection) => void }
type Endpoint = { url: string; http: URL; ws: URL }
const timeoutMs = 5_000
const callTimeouts: Partial<Record<RpcMethod, number>> = {
  'sessions.write': timeoutMs,
  'conversations.chatCatalog': 60_000,
  'git.commitMessage': 125_000
}

function endpoint(url: string): Endpoint {
  const http = new URL(url)
  const ws = new URL(url)
  http.protocol = ws.protocol === 'https:' || ws.protocol === 'wss:' ? 'https:' : 'http:'
  ws.protocol = http.protocol === 'https:' ? 'wss:' : 'ws:'
  http.pathname = '/health'
  return { url, http, ws }
}

export class CoreNodeClient {
  private socket: WebSocket | undefined
  private opening: Promise<RpcResult<'system.hello'>> | undefined
  private hello: RpcResult<'system.hello'> | undefined
  private closed = false
  private awaitingPong = false
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private readonly endpoints: readonly Endpoint[]
  private current: Endpoint

  constructor(
    urls: string | readonly string[],
    private readonly token: string,
    private readonly changed: (online: boolean) => void,
    private readonly receive: (method: Notification['method'], params: unknown) => void
  ) {
    const normalized = (typeof urls === 'string' ? [urls] : urls).map(url => new URL(url).href)
    this.endpoints = [...new Set(normalized)].map(endpoint)
    const [first] = this.endpoints
    if (!first) throw new Rejection('node-offline')
    this.current = first
  }

  get activeUrl(): string { return this.current.url }
  get compatible(): boolean { return this.hello?.protocolVersion === PROTOCOL_VERSION }

  private headers() { return { Authorization: `Bearer ${this.token}`, 'X-Conclave-Federation': '1' } }

  async health(): Promise<boolean> {
    const response = await fetch(this.current.http, { headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return false
    const body: unknown = await response.json()
    return typeof body === 'object' && body !== null && 'ok' in body && body.ok === true
  }

  async preview(path: string, method: 'GET' | 'HEAD', signal: AbortSignal): Promise<Response> {
    const hello = await this.connect()
    if (this.closed || !this.socket) throw new Rejection('node-offline')
    if (!this.compatible) throw new Rejection('node-protocol-incompatible')
    if (!hello.features?.includes('file-preview')) throw new Rejection('node-preview-unavailable')
    const url = new URL('/api/preview', this.current.http)
    url.searchParams.set('path', path)
    return fetch(url, {
      method, headers: { ...this.headers(), 'Accept-Encoding': 'identity' }, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
    })
  }

  connect(): Promise<RpcResult<'system.hello'>> {
    if (this.closed) return Promise.reject(new Rejection('node-offline'))
    if (this.hello) return Promise.resolve(this.hello)
    if (this.opening) return this.opening
    this.opening = this.open().finally(() => { this.opening = undefined })
    return this.opening
  }

  private async open(): Promise<RpcResult<'system.hello'>> {
    const candidates = [this.current, ...this.endpoints.filter(endpoint => endpoint !== this.current)]
    for (const candidate of candidates) {
      if (this.closed) break
      const connected = await this.connectEndpoint(candidate).catch(() => undefined)
      if (!connected || this.closed || this.socket !== connected.socket) continue
      this.current = candidate
      this.hello = connected.hello
      this.changed(true)
      return connected.hello
    }
    throw new Rejection('node-offline')
  }

  private async connectEndpoint(candidate: Endpoint) {
    const socket = new WebSocket(candidate.ws, { headers: this.headers(), handshakeTimeout: timeoutMs, maxPayload: 16 * 1024 * 1024 })
    this.socket = socket
    this.awaitingPong = false
    socket.on('pong', () => {
      if (this.socket === socket) this.awaitingPong = false
    })
    socket.on('message', bytes => {
      if (this.socket !== socket || this.closed) return
      let raw: unknown
      try { raw = JSON.parse(bytes.toString()) } catch { return }
      const result = RpcFrame.safeParse(raw)
      if (!result.success) return
      const frame = result.data
      if ('id' in frame) {
        const call = frame.id === null ? undefined : this.pending.get(frame.id)
        if ('error' in frame) {
          const remote = frame.error.data?.reason ?? ''
          const reason = /^[a-z][a-z0-9-]{0,80}$/.test(remote) ? remote : 'node-rpc-failed'
          call?.reject(new Rejection(reason))
        }
        if ('result' in frame) call?.resolve(frame.result)
      } else if (this.compatible) this.receive(frame.method, frame.params)
    })
    const opened = new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.on('error', () => reject(new Rejection('node-offline')))
      socket.once('close', () => {
        reject(new Rejection('node-offline'))
        if (this.socket !== socket) return
        this.socket = undefined
        const wasReady = Boolean(this.hello)
        this.hello = undefined
        for (const call of this.pending.values()) call.reject(new Rejection('node-offline'))
        if (wasReady) this.changed(false)
      })
    })
    try {
      await opened
      const hello = await this.request(socket, 'system.hello', { protocolVersion: PROTOCOL_VERSION })
      return { socket, hello }
    } catch (error) {
      socket.terminate()
      throw error
    }
  }

  async call<M extends RpcMethod>(method: M, params: unknown, required: readonly RequiredFeature[] = []): Promise<RpcResult<M>> {
    const hello = await this.connect()
    if (!this.compatible) throw new Rejection('node-protocol-incompatible')
    for (const { feature, rejection } of required) {
      if (!hello.features?.includes(feature)) throw rejection
    }
    if (!this.socket) throw new Rejection('node-offline')
    return this.request(this.socket, method, params, callTimeouts[method] ?? 45_000)
  }

  close(): void {
    this.closed = true
    this.socket?.terminate()
  }

  heartbeat(): void {
    const socket = this.socket
    if (socket?.readyState !== WebSocket.OPEN) return
    if (this.awaitingPong) socket.terminate()
    else {
      this.awaitingPong = true
      socket.ping()
    }
  }

  private async request<M extends RpcMethod>(socket: WebSocket, method: M, params: unknown, timeout = timeoutMs): Promise<RpcResult<M>> {
    const id = ++this.nextId
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        timer = setTimeout(() => reject(new Rejection('node-rpc-timeout')), timeout)
        timer.unref()
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), error => {
          if (error) reject(new Rejection('node-offline'))
        })
      })
      const checked = rpcSchemas[method].result.safeParse(result)
      if (!checked.success) throw new Rejection('node-invalid-response')
      return checked.data
    } finally {
      clearTimeout(timer)
      this.pending.delete(id)
    }
  }
}
