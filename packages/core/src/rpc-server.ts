import { timingSafeEqual } from 'node:crypto'
import os from 'node:os'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'
import { ZodError } from 'zod'
import {
  LEGACY_USAGE_WINDOW_KINDS,
  FilePreviewRequest,
  LineEntryRequest,
  RPC_ERROR,
  RpcRequest,
  isRpcMethod,
  rpcSchemas,
  type RpcMethod,
  type RpcNotificationName,
  type RpcNotificationParams,
  type RpcParsedParams,
  type RpcResult
} from '@conclave/protocol'
import { Rejection } from './rejection'
import { openFilePreview, previewErrorStatus, type RemoteFilePreview } from './file-preview'

export type Connection = {
  readonly federated?: boolean
  readonly attached: Set<string>
  readonly watching: Set<string>
  readonly browsing: Set<string>
  readonly wiring: Set<string>
  readonly usageKinds: Set<string>
  notify<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  onClose(listener: () => void): () => void
}

export type RpcHandlers = {
  [M in RpcMethod]: (
    params: RpcParsedParams<M>,
    connection: Connection
  ) => RpcResult<M> | Promise<RpcResult<M>>
}

export type RpcServer = {
  host: string
  port: number
  connections: ReadonlySet<Connection>
  broadcast<N extends RpcNotificationName>(name: N, params: RpcNotificationParams<N>): void
  close(): Promise<void>
}

function secretMatches(given: string, token: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function tokenMatches(url: string | undefined, token: string): boolean {
  return secretMatches(new URL(url ?? '/', 'ws://localhost').searchParams.get('token') ?? '', token)
}

function bearerMatches(req: IncomingMessage, token: string): boolean {
  const authorization = req.headers.authorization ?? ''
  return authorization.startsWith('Bearer ') && secretMatches(authorization.slice(7), token)
}

function cookieMatches(req: IncomingMessage, token: string): boolean {
  const cookie = req.headers.cookie
  if (!cookie) return false
  return cookie.split(';').some((part) => {
    const [name, ...value] = part.trim().split('=')
    return name === 'conclave_token' && secretMatches(value.join('='), token)
  })
}

// A preview may be a page or an SVG, so it is served as a document of its own: no script reachable
// from it can climb into the app it is shown beside.
const PREVIEW_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"
const PREVIEW_LIMIT_BYTES = 64 * 1024 * 1024

async function handleLineEntryRequest(
  req: IncomingMessage, res: ServerResponse, token: string, create: RpcHandlers['lines.create']
): Promise<void> {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    reply(405, { error: 'method-not-allowed' })
    return
  }
  if (!bearerMatches(req, token)) {
    res.setHeader('WWW-Authenticate', 'Bearer')
    reply(401, { error: 'unauthorized' })
    return
  }

  let raw: unknown
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 4 * 1024 * 1024) {
        res.setHeader('Connection', 'close')
        reply(413, { error: 'request-too-large' })
        return
      }
      chunks.push(chunk)
    }
    raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    reply(400, { error: 'invalid-json' })
    return
  }
  const request = LineEntryRequest.safeParse(raw)
  if (!request.success) {
    reply(400, { error: 'invalid-params', issues: request.error.issues })
    return
  }

  try {
    const result = await create(request.data, {
      attached: new Set(), watching: new Set(), browsing: new Set(), wiring: new Set(),
      usageKinds: new Set(), notify: () => {}, onClose: () => () => {}
    })
    reply(result.deduplicated ? 200 : 201, result)
  } catch (error) {
    if (error instanceof Rejection) {
      reply(400, { error: error.reason, message: error.message })
    } else {
      console.error('[conclave-core] lines.create failed', error)
      reply(500, { error: 'internal-error' })
    }
  }
}

function errorFrame(id: number | null, code: number, message: string, reason?: string): string {
  const data = reason ? { reason } : undefined
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, data } })
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
}

const webDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist')

export function getLanIp(): string | null {
  const interfaces = os.networkInterfaces()
  const virtualRegex = /^(docker|virbr|utun|veth|br-|vnet|tun|tap|zt)/i
  for (const name of Object.keys(interfaces)) {
    if (virtualRegex.test(name)) continue
    for (const iface of interfaces[name] ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  return null
}

type RpcServerOptions = {
  port: number
  token: string
  handlers: RpcHandlers
  remotePreview?: RemoteFilePreview
  // Lowered by tests so the size limit is proved without writing 64 MiB.
  previewLimitBytes?: number
}

export function createRpcServer(options: RpcServerOptions) {
  const { handlers, token } = options
  const previewLimitBytes = options.previewLimitBytes ?? PREVIEW_LIMIT_BYTES
  const connections = new Set<Connection>()
  let serverPort = options.port

  function dispatch<M extends RpcMethod>(method: M, raw: unknown, connection: Connection) {
    return handlers[method](rpcSchemas[method].params.parse(raw ?? {}), connection)
  }

  async function handleFrame(text: string, connection: Connection): Promise<string> {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return errorFrame(null, RPC_ERROR.parseError, 'invalid JSON')
    }
    const request = RpcRequest.safeParse(json)
    if (!request.success) {
      return errorFrame(null, RPC_ERROR.invalidRequest, 'invalid request')
    }
    const { id, method, params } = request.data
    if (!isRpcMethod(method)) {
      return errorFrame(id, RPC_ERROR.methodNotFound, `unknown method ${method}`)
    }
    try {
      const result = await dispatch(method, params, connection)
      return JSON.stringify({ jsonrpc: '2.0', id, result })
    } catch (error) {
      if (error instanceof ZodError) {
        return errorFrame(id, RPC_ERROR.invalidParams, error.message, 'invalid-params')
      }
      if (error instanceof Rejection) {
        return errorFrame(id, RPC_ERROR.rejected, error.message, error.reason)
      }
      console.error(`[conclave-core] ${method} failed`, error)
      return errorFrame(id, RPC_ERROR.internal, 'internal error')
    }
  }

  // A file a reply points at, read by Core itself: a browser has no conclave-preview protocol, so
  // it asks over HTTP with the token the app already holds in its cookie.
  async function handlePreviewRequest(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', PREVIEW_POLICY)
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (!(bearerMatches(req, token) || cookieMatches(req, token) || tokenMatches(req.url, token))) {
      reply(401, { error: 'unauthorized' })
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      reply(405, { error: 'method-not-allowed' })
      return
    }
    // URLSearchParams already decoded the query; a second decode would turn a literal %20 into a space.
    const parsed = FilePreviewRequest.safeParse(Object.fromEntries(url.searchParams))
    if (!parsed.success) {
      reply(400, { error: 'invalid-path' })
      return
    }
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const method = req.method
    try {
      const { size, body } = await openFilePreview(parsed.data, method, previewLimitBytes, async () => {
        if (!options.remotePreview) throw new Rejection('node-preview-unavailable')
        return options.remotePreview(parsed.data, method, controller.signal, req.headers['x-conclave-federation'] === '1')
      })
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(parsed.data.path).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': String(size)
      })
      if (body) await pipeline(body, res)
      else res.end()
    } catch (error) {
      if (res.headersSent) res.destroy()
      else {
        const reason = error instanceof Rejection ? error.reason : 'node-preview-failed'
        reply(previewErrorStatus[reason] ?? 502, { error: reason })
      }
    } finally {
      controller.abort()
    }
  }

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = parsedUrl.pathname
    if (pathname === '/api/preview') {
      await handlePreviewRequest(req, res, parsedUrl)
      return
    }
    if (pathname === '/api/lines') {
      await handleLineEntryRequest(req, res, token, handlers['lines.create'])
      return
    }
    if (pathname === '/health') {
      const ok = bearerMatches(req, token)
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ ok }))
      return
    }
    const isLoopback = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1'
    const cookieHeader = req.headers.cookie
    const hasValidCookie = Boolean(cookieHeader && cookieHeader.includes(`conclave_token=${token}`))
    const hasValidTokenInUrl = tokenMatches(req.url, token)

    if (pathname === '/api/auth/session') {
      const origin = req.headers.origin
      const host = req.headers.host
      let allowed = isLoopback || hasValidCookie || hasValidTokenInUrl
      if (origin && host) {
        try {
          const originUrl = new URL(origin)
          if ((originUrl.hostname === '127.0.0.1' || originUrl.hostname === 'localhost' || originUrl.host === host) && originUrl.host === host) {
            if (isLoopback || hasValidCookie || hasValidTokenInUrl) {
              allowed = true
            }
          }
        } catch {}
      }
      if (allowed) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `conclave_token=${token}; Path=/; SameSite=Lax`
        })
        res.end(JSON.stringify({ ok: true, version: '0.0.1', token }))
      } else {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'forbidden' }))
      }
      return
    }

    if (pathname.startsWith('/api/')) {
      res.writeHead(404).end()
      return
    }
    if (pathname === '/' || pathname === '/conclave' || pathname === '/conclave/') {
      if (hasValidTokenInUrl || isLoopback) {
        res.setHeader('Set-Cookie', `conclave_token=${token}; Path=/; SameSite=Lax`)
      }
    }

    let filePath = path.join(webDistDir, (pathname === '/' || pathname === '/conclave' || pathname === '/conclave/') ? 'index.html' : pathname.replace(/^\/+/, ''))
    if (!filePath.startsWith(webDistDir)) {
      res.writeHead(403).end('Forbidden')
      return
    }

    try {
      let fileStat = await stat(filePath)
      if (fileStat.isDirectory()) {
        filePath = path.join(filePath, 'index.html')
        fileStat = await stat(filePath)
      }
      const ext = path.extname(filePath)
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream'
      const content = await readFile(filePath)
      res.writeHead(200, { 'Content-Type': contentType })
      res.end(content)
    } catch {
      try {
        const indexPath = path.join(webDistDir, 'index.html')
        const content = await readFile(indexPath)
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(content)
      } catch {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(`<!DOCTYPE html><html><head><title>Conclave Core</title></head><body><h1>Conclave Core Running</h1><p>Web dist not built yet. Run <code>pnpm --filter @conclave/web build</code> or run Vite dev server at <a href="http://127.0.0.1:5173/?port=${serverPort}">http://127.0.0.1:5173/?port=${serverPort}</a>.</p></body></html>`)
      }
    }
  }

  const httpServer = createServer((req, res) => {
    void handleHttpRequest(req, res)
  })

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: 4 * 1024 * 1024,
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      if (req.headers['x-conclave-federation'] !== undefined || req.headers.authorization !== undefined) {
        return bearerMatches(req, token)
      }
      if (tokenMatches(req.url, token)) return true
      const cookieHeader = req.headers.cookie
      if (cookieHeader && cookieHeader.includes(`conclave_token=${token}`)) return true
      const isLoopback = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1'
      const host = req.headers.host
      const origin = req.headers.origin
      if (isLoopback && host && origin) {
        try {
          const originUrl = new URL(origin)
          if ((originUrl.hostname === '127.0.0.1' || originUrl.hostname === 'localhost') && originUrl.host === host) {
            return true
          }
        } catch {}
      }
      return false
    }
  })

  wss.on('connection', (socket, req) => {
    const send = (frame: string) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame)
      }
    }
    const closeListeners = new Set<() => void>()
    const connection: Connection = {
      federated: req.headers['x-conclave-federation'] === '1',
      attached: new Set(),
      watching: new Set(),
      wiring: new Set(),
      browsing: new Set(),
      usageKinds: new Set(LEGACY_USAGE_WINDOW_KINDS),
      notify: (name, params) => send(JSON.stringify({ jsonrpc: '2.0', method: name, params })),
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => closeListeners.delete(listener)
      }
    }
    connections.add(connection)
    socket.on('message', (data) => {
      void handleFrame(data.toString(), connection).then(send)
    })
    socket.on('close', () => {
      connections.delete(connection)
      closeListeners.forEach((listener) => listener())
    })
  })

  return { httpServer, wss, connections, setPort: (port: number) => { serverPort = port } }
}

export function startRpcServer(options: RpcServerOptions & { host?: string }): Promise<RpcServer> {
  const { httpServer, wss, connections, setPort } = createRpcServer(options)

  return new Promise((resolve, reject) => {
    const targetHost = options.host ?? '127.0.0.1'
    httpServer.once('error', reject)
    httpServer.listen(options.port, targetHost, () => {
      const address = httpServer.address()
      const port = address !== null && typeof address === 'object' ? address.port : options.port
      setPort(port)
      const lanIp = getLanIp()
      console.log(`Conclave Core listening on ${targetHost}:${port}`)
      console.log(`  ➜  Local:   http://127.0.0.1:${port}/conclave`)
      if (lanIp && (targetHost === '0.0.0.0' || targetHost === lanIp)) {
        console.log(`  ➜  Network: http://${lanIp}:${port}/conclave`)
      }
      resolve({
        host: targetHost,
        port,
        connections,
        broadcast: (name, params) => connections.forEach((c) => c.notify(name, params)),
        close: () =>
          new Promise((done) => {
            wss.clients.forEach((client) => client.terminate())
            wss.close(() => {
              httpServer.close(() => done())
            })
          })
      })
    })
  })
}
