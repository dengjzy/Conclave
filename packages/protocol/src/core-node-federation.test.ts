import { describe, expect, it } from 'vitest'
import { Node, NodeTransport } from './execution-node'
import { PROTOCOL_VERSION, rpcSchemas } from './rpc'

describe('Core node federation wire', () => {
  it('loads legacy node transports and negotiates on protocol 19', () => {
    expect(PROTOCOL_VERSION).toBe(19)
    for (const transport of [
      { kind: 'local' },
      { kind: 'ssh', host: 'builder', defaultCwd: '/work' },
      { kind: 'http', url: 'http://builder:8081', credentialKey: 'worker' },
      { kind: 'custom_command', command: '/opt/runner', args: ['--'] }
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

  it('preserves original requests and accepts optional node and space scopes', () => {
    expect(rpcSchemas['terminals.open'].params.parse({ cwd: '/work' })).toEqual({ cwd: '/work' })
    expect(rpcSchemas['modelProviders.list'].params.parse({})).toEqual({})
    expect(rpcSchemas['sessionImports.list'].params.parse({ nodeId: 'ubuntu-build', spaceId: 'work' }))
      .toEqual({ nodeId: 'ubuntu-build', spaceId: 'work' })
  })
})
