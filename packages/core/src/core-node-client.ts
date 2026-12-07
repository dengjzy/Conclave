import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, RpcFrame, rpcSchemas, type RpcMethod, type RpcResult } from '@conclave/protocol'
import { Rejection } from './rejection'

type Notification = Extract<RpcFrame, { method: string; params: unknown; id?: never }>
type Pending = { resolve: (data: unknown) => void; reject: (error: Rejection) => void }
const timeoutMs = 5_000

export class CoreNodeClient {
  private socket: WebSocket | undefined
  private opening: Promise<RpcResult<'system.hello'>> | undefined
  private hello: RpcResult<'system.hello'> | undefined
  private awaitingPong = false
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private readonly http: URL
  private readonly ws: URL

  constructor(
    url: string,
    private readonly token: string,
    private readonly changed: (online: boolean) => void,
    private readonly receive: (method: Notification['method'], params: unknown) => void
  ) {
    this.http = new URL(url)
    this.ws = new URL(url)
    this.http.protocol = this.ws.protocol === 'https:' || this.ws.protocol === 'wss:' ? 'https:' : 'http:'
    this.ws.protocol = this.http.protocol === 'https:' ? 'wss:' : 'ws:'
    this.http.pathname = '/health'
  }

  get compatible(): boolean { return this.hello?.protocolVersion === PROTOCOL_VERSION }

  private headers() { return { Authorization: `Bearer ${this.token}`, 'X-Conclave-Federation': '1' } }

  async health(): Promise<boolean> {
    const response = await fetch(this.http, { headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return false
    const body: unknown = await response.json()
    return typeof body === 'object' && body !== null && 'ok' in body && body.ok === true
  }

  connect(): Promise<RpcResult<'system.hello'>> {
    if (this.hello) return Promise.resolve(this.hello)
    if (this.opening) return this.opening
    const socket = new WebSocket(this.ws, { headers: this.headers(), handshakeTimeout: timeoutMs, maxPayload: 16 * 1024 * 1024 })
    this.socket = socket
    this.awaitingPong = false
    socket.on('pong', () => { this.awaitingPong = false })
    socket.on('message', bytes => {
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
      } else this.receive(frame.method, frame.params)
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
    this.opening = opened.then(async () => {
      const hello = await this.request(socket, 'system.hello', { protocolVersion: PROTOCOL_VERSION })
      if (this.socket !== socket) throw new Rejection('node-offline')
      this.hello = hello
      this.changed(true)
      return hello
    }).catch((error: unknown) => {
      socket.terminate()
      throw error
    }).finally(() => { this.opening = undefined })
    return this.opening
  }

  async call<M extends RpcMethod>(method: M, params: unknown): Promise<RpcResult<M>> {
    await this.connect()
    if (!this.compatible) throw new Rejection('node-protocol-incompatible')
    if (!this.socket) throw new Rejection('node-offline')
    const callTimeout = method === 'sessions.write' ? timeoutMs : method === 'git.commitMessage' ? 125_000 : 45_000
    return this.request(this.socket, method, params, callTimeout)
  }

  close(): void { this.socket?.terminate() }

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
