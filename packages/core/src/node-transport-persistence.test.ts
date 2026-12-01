import { expect, it } from 'vitest'
import { roundtripNode } from '../test/workflow-roundtrip-fixture'

it('restores local process placement', () => {
  const fields = { transport: { kind: 'local' }, supportsAgentHost: true }
  const node = roundtripNode(fields)
  expect(node).toMatchObject(fields)
  expect(node.sharedMountRoot).toBeNull()
})

it('retains SSH identity, port and remote working directory', () => {
  const fields = {
    transport: {
      kind: 'ssh',
      host: 'builder',
      user: 'ci',
      port: 2222,
      identityFile: '/keys/builder',
      defaultCwd: '/build'
    }
  }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains the worker URL and credential reference', () => {
  const fields = { transport: { kind: 'http', url: 'http://127.0.0.1:9412', credentialKey: 'lab-token' } }
  expect(roundtripNode(fields)).toMatchObject(fields)
})

it('retains a custom worker command and exact argument boundaries', () => {
  const fields = { transport: { kind: 'custom_command', command: 'worker', args: ['--name', 'Lab One'] } }
  expect(roundtripNode(fields)).toMatchObject(fields)
})
