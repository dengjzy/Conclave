import { readFile } from 'node:fs/promises'
import path from 'node:path'

export async function readLocalCore(home) {
  const { port, token, protocolVersion } = JSON.parse(await readFile(path.join(home, 'core.json'), 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || token.length < 32 || !Number.isInteger(protocolVersion)) {
    throw new Error('The local Core endpoint file is invalid.')
  }
  return { url: `http://127.0.0.1:${port}`, token, protocolVersion }
}

export async function connectLocalCore({ token, url }, notify = () => {}, createSocket = (endpoint) => new WebSocket(endpoint)) {
  const ws = new URL(url)
  ws.protocol = 'ws:'
  ws.searchParams.set('token', token)
  const socket = createSocket(ws)
  const pending = new Map()
  let nextId = 0
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('Unable to open the local Core WebSocket.')), { once: true })
      socket.addEventListener('close', () => reject(new Error('The local Core WebSocket disconnected.')), { once: true })
      AbortSignal.timeout(5000).addEventListener('abort', () => reject(new Error('The local Core WebSocket timed out.')), { once: true })
    })
    socket.addEventListener('message', ({ data }) => {
      const frame = JSON.parse(data)
      if (frame.method) return notify(frame.method, frame.params)
      const request = pending.get(frame.id)
      if (!request) return
      pending.delete(frame.id)
      clearTimeout(request.timer)
      if (frame.error) request.reject(new Error(`${request.method} failed (${frame.error.data?.reason ?? frame.error.code}).`))
      else request.resolve(frame.result)
    })
    socket.addEventListener('close', () => {
      for (const request of pending.values()) {
        clearTimeout(request.timer)
        request.reject(new Error('The local Core WebSocket disconnected.'))
      }
      pending.clear()
    }, { once: true })
    return {
      request(method, params = {}, timeout = 5000) {
        return new Promise((resolve, reject) => {
          const id = ++nextId
          const timer = setTimeout(() => {
            pending.delete(id)
            reject(new Error(`${method} timed out.`))
          }, timeout)
          pending.set(id, { method, resolve, reject, timer })
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
        })
      },
      close() { socket.close() }
    }
  } catch (error) {
    socket.close()
    throw error
  }
}
