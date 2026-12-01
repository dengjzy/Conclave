import { resource } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { ResourceInput } from '@conclave/protocol'

it('preserves a database MCP endpoint', () => {
  const original = resource
  const invalid = ResourceInput.safeParse({ ...original, connector: { mcpHttpUrl: 'intranet' } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('connector.mcpHttpUrl')
  const corrected = ResourceInput.parse({ ...original, connector: { mcpHttpUrl: 'https://db.local/mcp' } })
  expect(corrected).toMatchObject({ connector: { mcpHttpUrl: 'https://db.local/mcp' } })
})

it('requires a nonempty sync command vector', () => {
  const original = resource
  const invalid = ResourceInput.safeParse({ ...original, connector: { syncCommand: [] } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('connector.syncCommand')
  const corrected = ResourceInput.parse({ ...original, connector: { syncCommand: ['catalog', 'sync'] } })
  expect(corrected).toMatchObject({ connector: { syncCommand: ['catalog', 'sync'] } })
})

it('validates read-only tool names', () => {
  const original = resource
  const invalid = ResourceInput.safeParse({ ...original, connector: { readOnlyRules: [{ tool: '' }] } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('connector.readOnlyRules.0.tool')
  const corrected = ResourceInput.parse({ ...original, connector: { readOnlyRules: [{ tool: 'list_tables', strictArgs: true }] } })
  expect(corrected).toMatchObject({ connector: { readOnlyRules: [{ tool: 'list_tables', strictArgs: true }] } })
})

it('requires nonempty MCP stdio executables', () => {
  const original = resource
  const invalid = ResourceInput.safeParse({ ...original, connector: { mcpStdio: { command: '', args: [] } } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('connector.mcpStdio.command')
  const corrected = ResourceInput.parse({ ...original, connector: { mcpStdio: { command: 'db-mcp', args: ['--read-only'] } } })
  expect(corrected).toMatchObject({ connector: { mcpStdio: { command: 'db-mcp', args: ['--read-only'] } } })
})
