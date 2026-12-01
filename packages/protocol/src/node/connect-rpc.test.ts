import { afterEach, expect, it, vi } from 'vitest'
import { connectRpc } from '../client'
import { RpcRequest, PROTOCOL_VERSION } from '../rpc'
import { DAEMON_PROTOCOL_VERSION } from './daemon-protocol'

let socket: Socket
class Socket {
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  frames: ReturnType<typeof RpcRequest.parse>[] = []
  closeCount = 0
  constructor() { socket = this }
  send(frame: string) { this.frames.push(RpcRequest.parse(JSON.parse(frame))) }
  close() { this.closeCount++; this.onclose?.() }
  reply(result: unknown) { this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: 1, result }) }) }
}
function connect() {
  vi.stubGlobal('WebSocket', Socket)
  return connectRpc('ws://127.0.0.1/')
}
afterEach(() => vi.unstubAllGlobals())

it('negotiates v19 without changing the daemon wire version', async () => {
  const connected = connect()
  socket.onopen?.()
  expect(socket.frames[0]).toMatchObject({ method: 'system.hello', params: { protocolVersion: 19 } })
  socket.reply({ protocolVersion: PROTOCOL_VERSION, serverVersion: 'dev', features: ['workflow-runs-v2'] })
  const client = await connected
  expect(client.features).toEqual(['workflow-runs-v2'])
  expect(DAEMON_PROTOCOL_VERSION).toBe(3)
  client.close()
  await expect(client.closed).resolves.toBeUndefined()
})

it.each([18,20])('rejects core v%i and closes the mismatched transport', async (version) => {
  const connected = connect()
  socket.onopen?.()
  socket.reply({ protocolVersion: version, serverVersion: 'dev', features: [] })
  await expect(connected).rejects.toThrow(`protocol mismatch: client 19, core ${version}`)
  expect(socket.closeCount).toBe(1)
})

it('rejects a transport closed before the handshake', async () => {
  const connected = connect()
  socket.close()
  await expect(connected).rejects.toThrow('cannot connect')
  expect(socket.frames).toEqual([])
})

it('rejects a malformed capability list before publishing a usable client', async () => {
  const connected = connect()
  socket.onopen?.()
  socket.reply({ protocolVersion: 19, serverVersion: 'dev', features: [1] })
  await expect(connected).rejects.toThrow()
  expect(socket.closeCount).toBe(1)
})
