import { describe, expect, it } from 'vitest'
import { Node, NodeTransport } from './execution-node'
import { initialAgentCliStatus } from './agent-cli'
import { PROTOCOL_VERSION, rpcNotifications, rpcSchemas } from './rpc'

describe('Core node federation wire', () => {
  it('loads legacy node transports and negotiates on protocol 19', () => {
    expect(PROTOCOL_VERSION).toBe(19)
    for (const transport of [
      { kind: 'local' },
      { kind: 'ssh', host: 'builder', defaultCwd: '/work' },
      { kind: 'http', url: 'http://builder:8081', credentialKey: 'worker' },
      { kind: 'custom_command', command: '/opt/runner', args: ['--'] },
      { kind: 'core', url: 'http://builder:43551' }
    ]) expect(Node.parse({ id: 'builder', label: 'Builder', transport }).transport).toEqual(transport)
  })

  it('accepts core pairing metadata and drops the input secret from reads', () => {
    const transport = { kind: 'core', url: 'http://127.0.0.1:9701', sshTarget: { host: 'ubuntu-build.local', remoteHome: '/srv/conclave' } }
    const input = rpcSchemas['nodes.save'].params.parse({ id: 'ubuntu-build', label: 'Ubuntu', transport, token: 'private-token' })
    expect(input.token).toBe('private-token')
    expect(rpcSchemas['nodes.get'].result.parse({ ...input, hasCredential: true })).toMatchObject({ transport, hasCredential: true })
    expect(rpcSchemas['nodes.get'].result.parse(input)).not.toHaveProperty('token')
    expect(NodeTransport.safeParse({ kind: 'core', url: 'https://builder/?token=private-token' }).success).toBe(false)
    expect(NodeTransport.safeParse({ kind: 'core', url: 'https://secret@builder/' }).success).toBe(false)
  })

  it('round-trips endpoint and tunnel configuration and reports the active endpoint', () => {
    const activeUrl = 'http://127.0.0.1:43552/'
    const transport = {
      kind: 'core',
      url: 'https://builder.example/',
      fallbackUrls: [activeUrl],
      sshTarget: { host: 'builder.example', remotePort: 43551, manageTunnel: true }
    }
    const input = rpcSchemas['nodes.save'].params.parse({ id: 'builder', label: 'Builder', transport, keepCredential: true })
    expect(input).toMatchObject({ transport, keepCredential: true })

    const runtime = { activeUrl, tunnelState: 'active' }
    const core = {
      daemon: true, pty: true, serverVersion: 'test', protocolVersion: PROTOCOL_VERSION,
      compatible: true, environment: null, modelProviders: [], activeUrl
    }
    const output = rpcSchemas['nodes.inspect'].result.parse({ ...input, ...runtime, core })
    expect(output).toMatchObject({ transport, ...runtime, core })
    expect(output).not.toHaveProperty('keepCredential')
    expect(Node.parse({ ...output, tunnelState: 'error', tunnelError: 'Permission denied' }))
      .toMatchObject({ tunnelState: 'error', tunnelError: 'Permission denied' })
  })

  it('bounds fallback URLs, tunnel ports and tunnel errors', () => {
    const transport = { kind: 'core', url: 'https://builder.example/' }
    const node = { id: 'builder', label: 'Builder', transport }
    expect(NodeTransport.safeParse({ ...transport, fallbackUrls: Array(8).fill(transport.url) }).success).toBe(true)
    expect(NodeTransport.safeParse({ ...transport, fallbackUrls: Array(9).fill(transport.url) }).success).toBe(false)
    expect(NodeTransport.safeParse({ ...transport, fallbackUrls: ['invalid-url'] }).success).toBe(false)
    expect(NodeTransport.safeParse({ ...transport, fallbackUrls: ['https://secret@builder/'] }).success).toBe(false)
    expect(NodeTransport.safeParse({ ...transport, sshTarget: { host: 'builder', remotePort: 65536 } }).success).toBe(false)
    expect(NodeTransport.safeParse({ ...transport, sshTarget: { host: 'builder', remotePort: 0 } }).success).toBe(false)
    expect(Node.safeParse({ ...node, tunnelState: 'error', tunnelError: 'x'.repeat(401) }).success).toBe(false)
  })

  it('preserves original requests and accepts optional node and space scopes', () => {
    expect(rpcSchemas['terminals.open'].params.parse({ cwd: '/work' })).toEqual({ cwd: '/work' })
    expect(rpcSchemas['modelProviders.list'].params.parse({})).toEqual({})
    expect(rpcSchemas['sessionImports.list'].params.parse({ nodeId: 'ubuntu-build', spaceId: 'work' }))
      .toEqual({ nodeId: 'ubuntu-build', spaceId: 'work' })
    expect(rpcSchemas['sessionImports.delete'].params.parse({ agent: 'claude', sessionId: 'session-1' }))
      .toEqual({ agent: 'claude', sessionId: 'session-1' })
    expect(rpcSchemas['sessionImports.delete'].params.parse({ nodeId: 'ubuntu-build', spaceId: 'work', agent: 'claude', sessionId: 'session-1' }))
      .toEqual({ nodeId: 'ubuntu-build', spaceId: 'work', agent: 'claude', sessionId: 'session-1' })
  })

  it.each([
    ['system.environment', { refresh: true }],
    ['system.agentCliStatus', { refresh: true }],
    ['system.upgradeAgentCli', { agent: 'opencode' }],
    ['system.upgradeAllAgentClis', { agents: ['opencode'] }],
    ['system.cancelAgentCliUpgrade', { agent: 'opencode' }],
    ['system.installAgentCli', { agent: 'opencode' }]
  ] as const)('accepts local and node-scoped %s requests', (method, params) => {
    const scope = { nodeId: 'ubuntu-build', spaceId: 'work' }
    expect(rpcSchemas[method].params.parse(params)).toEqual(params)
    expect(rpcSchemas[method].params.parse({ ...params, ...scope })).toEqual({ ...params, ...scope })
  })

  it('keeps local notifications readable and preserves the remote source', () => {
    const nodeId = 'ubuntu-build'
    const status = initialAgentCliStatus('opencode')
    const environment = { checks: [], searchPath: [], checkedAt: 0 }
    expect(rpcNotifications['system.agentCliChanged'].parse({ status })).toEqual({ status })
    expect(rpcNotifications['system.agentCliChanged'].parse({ status, nodeId })).toEqual({ status, nodeId })
    expect(rpcNotifications['system.environmentChanged'].parse({ environment })).toEqual({ environment })
    expect(rpcNotifications['system.environmentChanged'].parse({ environment, nodeId })).toEqual({ environment, nodeId })
  })

})
