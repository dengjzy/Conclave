import { node } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { Node } from '@conclave/protocol'

it('validates stable host IDs', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, id: 'Bad label' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('id')
  const corrected = Node.parse({ ...original, id: 'new-node' })
  expect(corrected).toMatchObject({ id: 'new-node' })
})

it('requires a display name', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, label: ' ' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('label')
  const corrected = Node.parse({ ...original, label: 'Board' })
  expect(corrected).toMatchObject({ label: 'Board' })
})

it('bounds concurrency for shared hosts', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, maxConcurrency: 65 })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('maxConcurrency')
  const corrected = Node.parse({ ...original, maxConcurrency: 64 })
  expect(corrected).toMatchObject({ maxConcurrency: 64 })
})

it('refuses zero execution slots', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, maxConcurrency: 0 })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('maxConcurrency')
  const corrected = Node.parse({ ...original, maxConcurrency: 1 })
  expect(corrected).toMatchObject({ maxConcurrency: 1 })
})

it('restricts lease mode to supported policies', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, leaseMode: 'both' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('leaseMode')
  const corrected = Node.parse({ ...original, leaseMode: 'exclusive' })
  expect(corrected).toMatchObject({ leaseMode: 'exclusive' })
})

it('requires an explicit hostname for SSH', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, transport: { kind: 'ssh', host: '' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('transport.host')
  const corrected = Node.parse({ ...original, transport: { kind: 'ssh', host: 'bench', port: 22 } })
  expect(corrected).toMatchObject({ transport: { kind: 'ssh', host: 'bench', port: 22 } })
})

it('validates HTTP service URLs', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, transport: { kind: 'http', url: 'node' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('transport.url')
  const corrected = Node.parse({ ...original, transport: { kind: 'http', url: 'http://node.local' } })
  expect(corrected).toMatchObject({ transport: { kind: 'http', url: 'http://node.local' } })
})

it('rejects invalid SSH ports', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, transport: { kind: 'ssh', host: 'gw', port: 0 } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('transport.port')
  const corrected = Node.parse({ ...original, transport: { kind: 'ssh', host: 'gw', port: 2222 } })
  expect(corrected).toMatchObject({ transport: { kind: 'ssh', host: 'gw', port: 2222 } })
})

it('requires a command executable', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, transport: { kind: 'custom_command', command: '' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('transport.command')
  const corrected = Node.parse({ ...original, transport: { kind: 'custom_command', command: 'worker', args: ['--stdio'] } })
  expect(corrected).toMatchObject({ transport: { kind: 'custom_command', command: 'worker', args: ['--stdio'] } })
})

it('rejects an empty idle assertion', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, idleProbe: { command: ['check'], requiredEquals: {} } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('idleProbe.requiredEquals')
  const corrected = Node.parse({ ...original, idleProbe: { command: ['check'], requiredEquals: { busy: false } } })
  expect(corrected).toMatchObject({ idleProbe: { command: ['check'], requiredEquals: { busy: false } } })
})

it('requires exactly one health probe transport', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, idleProbe: { command: ['check'], httpPath: '/status', requiredEquals: { ok: true } } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('idleProbe')
  const corrected = Node.parse({ ...original, idleProbe: { httpPath: '/status', requiredEquals: { ok: true } } })
  expect(corrected).toMatchObject({ idleProbe: { httpPath: '/status', requiredEquals: { ok: true } } })
})

it('rejects ambiguous MCP service URLs and commands', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, mcpServices: [{ id: 'db', title: 'DB', httpPath: '/db', stdioCommand: ['db'] }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('mcpServices.0')
  const corrected = Node.parse({ ...original, mcpServices: [{ id: 'db', title: 'DB', stdioCommand: ['db'] }] })
  expect(corrected).toMatchObject({ mcpServices: [{ id: 'db', title: 'DB', stdioCommand: ['db'] }] })
})

it('requires a positive timeout for named capabilities', () => {
  const original = node
  const invalid = Node.safeParse({ ...original, capabilities: [{ id: 'flash', title: 'Flash', timeoutMs: 0 }] })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('capabilities.0.timeoutMs')
  const corrected = Node.parse({ ...original, capabilities: [{ id: 'flash', title: 'Flash', timeoutMs: 1000 }] })
  expect(corrected).toMatchObject({ capabilities: [{ id: 'flash', title: 'Flash', timeoutMs: 1000 }] })
})
