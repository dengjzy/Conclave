import { EventEmitter, once } from 'node:events'
import { createServer, type Server } from 'node:net'
import { PassThrough } from 'node:stream'
import { Node } from '@conclave/protocol'
import { describe, expect, it, vi } from 'vitest'
import { CoreNodeTunnelSupervisor, loopbackTunnelPort, sshTunnelArgs } from './core-node-tunnel'

class SshProcess extends EventEmitter {
  readonly stderr = new PassThrough()
  readonly kill = vi.fn(() => true)
}

function managedNode(port: number, id = 'builder', host = 'build.local') {
  return Node.parse({
    id, label: id,
    transport: { kind: 'core', url: `http://127.0.0.1:${port}`, sshTarget: { host, manageTunnel: true } }
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}

describe('managed Core tunnel configuration', () => {
  it('chooses the first loopback endpoint and recognizes standard URL ports', () => {
    expect(loopbackTunnelPort(['https://build.local', 'invalid', 'http://localhost:0', 'ws://[::1]:43552/core', 'http://127.0.0.1:43553'])).toBe(43552)
    expect(loopbackTunnelPort(['http://127.0.0.1:80'])).toBe(80)
    expect(loopbackTunnelPort(['https://localhost'])).toBe(443)
    expect(loopbackTunnelPort(['wss://[::1]'])).toBe(443)
    expect(loopbackTunnelPort(['http://build.local:43552', 'ftp://127.0.0.1'])).toBeNull()
  })

  it('builds a direct argv forward with options before the destination', () => {
    expect(sshTunnelArgs(43552, { host: 'build.local', user: 'dev', port: 2222, identityFile: '/keys/build key', remotePort: 9700 })).toEqual([
      '-N', '-T',
      '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-p', '2222', '-i', '/keys/build key',
      '-L', '127.0.0.1:43552:127.0.0.1:9700', '--', 'dev@build.local'
    ])
    expect(sshTunnelArgs(1234, { host: '-build.local' }).slice(-4)).toEqual(['-L', '127.0.0.1:1234:127.0.0.1:43551', '--', '-build.local'])
    expect(() => sshTunnelArgs(1234, { host: 'build\nlocal' })).toThrow('whitespace or control characters')
    expect(() => sshTunnelArgs(1234, { host: 'build.local', user: 'de\u0000v' })).toThrow('whitespace or control characters')
  })
})

describe('CoreNodeTunnelSupervisor', () => {
  it('reuses an external listener and starts a tunnel when that listener drops', async () => {
    const external = createServer(socket => socket.destroy())
    const child = new SshProcess()
    const spawnProcess = vi.fn(() => child)
    const onChange = vi.fn()
    const tunnels = new CoreNodeTunnelSupervisor({ spawnProcess, onChange })
    await once(external.listen(0, '127.0.0.1'), 'listening')
    try {
      const address = external.address()
      if (!address || typeof address === 'string') throw new Error('expected a TCP listener')
      const node = managedNode(address.port)
      await tunnels.ensure(node)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'active' })
      expect(spawnProcess).not.toHaveBeenCalled()
      await tunnels.refresh(node)
      expect(spawnProcess).not.toHaveBeenCalled()

      await close(external)
      const refreshing = tunnels.refresh(node)
      let ensured = false
      const ensuring = tunnels.ensure(node).then(() => { ensured = true })
      await refreshing
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'connecting' })
      expect(ensured).toBe(false)
      expect(spawnProcess).toHaveBeenCalledExactlyOnceWith('ssh', sshTunnelArgs(address.port, { host: 'build.local' }), {
        stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true
      })
      expect(onChange).toHaveBeenLastCalledWith(node.id)
      await once(external.listen(address.port, '127.0.0.1'), 'listening')
      await ensuring
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'active' })
      tunnels.stop(node.id)
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
      expect(tunnels.status(node.id)).toBeUndefined()
    } finally {
      tunnels.stopAll()
      if (external.listening) await close(external)
    }
  })

  it('reports readiness, backs off repeated exits and clips SSH errors', async () => {
    vi.useFakeTimers()
    let forwarding = false
    const initial = new SshProcess()
    const denied = new SshProcess()
    const reconnected = new SshProcess()
    const unavailable = new SshProcess()
    const spawnProcess = vi.fn<() => SshProcess>()
      .mockReturnValueOnce(initial).mockReturnValueOnce(denied)
      .mockReturnValueOnce(reconnected).mockReturnValueOnce(unavailable)
    const tunnels = new CoreNodeTunnelSupervisor({ spawnProcess, probePort: async () => forwarding, backoffMs: [20, 40] })
    const node = managedNode(43552)
    try {
      const ensuring = tunnels.ensure(node)
      await vi.advanceTimersByTimeAsync(0)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'connecting' })
      expect(spawnProcess).toHaveBeenCalledTimes(1)

      forwarding = true
      await vi.advanceTimersByTimeAsync(100)
      await ensuring
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'active' })

      forwarding = false
      initial.emit('exit', 255)
      initial.emit('close', 255)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'reconnecting' })
      await vi.advanceTimersByTimeAsync(19)
      expect(spawnProcess).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(spawnProcess).toHaveBeenCalledTimes(2)

      const error = `dev@build.local: Permission denied (publickey). ${'x'.repeat(500)}`
      denied.emit('exit', 255)
      denied.stderr.write(error)
      denied.emit('close', 255)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'error', tunnelError: error.slice(0, 400) })
      await vi.advanceTimersByTimeAsync(39)
      expect(spawnProcess).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(spawnProcess).toHaveBeenCalledTimes(3)

      const anotherNode = managedNode(43553, 'builder-two')
      tunnels.sync(anotherNode)
      await vi.advanceTimersByTimeAsync(0)
      expect(spawnProcess).toHaveBeenCalledTimes(4)
      unavailable.emit('error', new Error('spawn ssh ENOENT'))
      expect(tunnels.status(anotherNode.id)).toEqual({ tunnelState: 'error', tunnelError: 'spawn ssh ENOENT' })
      tunnels.stopAll()
      reconnected.emit('exit', 0)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reconnected.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
      expect(tunnels.status(node.id)).toBeUndefined()
      expect(tunnels.status(anotherNode.id)).toBeUndefined()
      expect(spawnProcess).toHaveBeenCalledTimes(4)
    } finally {
      tunnels.stopAll()
      vi.useRealTimers()
    }
  })

  it('retries if a subprocess keeps SSH stderr open after exit', async () => {
    vi.useFakeTimers()
    const initial = new SshProcess()
    const replacement = new SshProcess()
    const spawnProcess = vi.fn<() => SshProcess>().mockReturnValueOnce(initial).mockReturnValueOnce(replacement)
    const tunnels = new CoreNodeTunnelSupervisor({ spawnProcess, probePort: async () => false, backoffMs: [20] })
    const node = managedNode(43552)
    try {
      tunnels.sync(node)
      await vi.advanceTimersByTimeAsync(0)
      initial.emit('exit', 255)
      await vi.advanceTimersByTimeAsync(400)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'reconnecting' })
      await vi.advanceTimersByTimeAsync(20)
      expect(spawnProcess).toHaveBeenCalledTimes(2)
      initial.emit('close', 255)
      expect(tunnels.status(node.id)).toEqual({ tunnelState: 'connecting' })
    } finally {
      tunnels.stopAll()
      vi.useRealTimers()
    }
  })

  it('waits for a replaced child to release its port and ignores a stopped probe', async () => {
    const child = new SshProcess()
    const spawnProcess = vi.fn(() => child)
    let finishProbe: () => void = () => { throw new Error('probe is unavailable') }
    const probe = new Promise<boolean>(resolve => { finishProbe = () => resolve(false) })
    const probePort = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockReturnValue(probe)
    const tunnels = new CoreNodeTunnelSupervisor({ spawnProcess, probePort })
    const original = managedNode(43552)
    const updated = managedNode(43552, original.id, 'replacement.local')
    try {
      await tunnels.ensure(original)
      expect(tunnels.status(original.id)).toEqual({ tunnelState: 'active' })
      const ensuring = tunnels.ensure(updated)
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
      expect(probePort).toHaveBeenCalledTimes(2)
      child.emit('exit', 0)
      await vi.waitFor(() => expect(probePort).toHaveBeenCalledTimes(3))
      tunnels.stop(updated.id)
      finishProbe()
      await ensuring
      expect(spawnProcess).toHaveBeenCalledTimes(1)
      expect(tunnels.status(updated.id)).toBeUndefined()
    } finally {
      tunnels.stopAll()
    }
  })

  it('reports a configuration error when no endpoint can host the forwarding listener', async () => {
    const node = Node.parse({
      id: 'builder', label: 'Builder', transport: { kind: 'core', url: 'https://build.local', sshTarget: { host: 'build.local', manageTunnel: true } }
    })
    const spawnProcess = vi.fn(() => new SshProcess())
    const tunnels = new CoreNodeTunnelSupervisor({ spawnProcess })
    await tunnels.ensure(node)
    expect(tunnels.status(node.id)).toEqual({
      tunnelState: 'error', tunnelError: 'Managed SSH tunnel requires a loopback URL (e.g. http://127.0.0.1:43552)'
    })
    expect(spawnProcess).not.toHaveBeenCalled()
    tunnels.sync(Node.parse({ id: node.id, label: node.label, transport: { kind: 'local' } }))
    expect(tunnels.status(node.id)).toBeUndefined()
  })
})
