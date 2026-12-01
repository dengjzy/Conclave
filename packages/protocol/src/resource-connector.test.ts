import { expect, it } from 'vitest'
import { ResourceConnector } from './resource'
import { ResourceInput } from './workflow-rpc'

it('accepts a database sync command as argv', () => {
  const connector = ResourceConnector.parse({ syncCommand: ['sqlite3', '-readonly', 'space name.db', '.schema'] })
  expect(connector.syncCommand).toEqual(['sqlite3', '-readonly', 'space name.db', '.schema'])
  expect(ResourceConnector.safeParse({ syncCommand: 'sqlite3 -readonly' }).success).toBe(false)
})

it('limits read-only MCP calls to explicit argument rules', () => {
  expect(ResourceConnector.parse({ mcpServerName: 'catalog', readOnlyRules: [{ tool: 'databases', args: { includeViews: { allowedValues: [false] } } }] }).readOnlyRules?.[0]?.args?.includeViews)
    .toEqual({ allowedValues: [false], allowOmitted: false })
})

it('rejects a connector lacking its command or URL', () => {
  expect(ResourceConnector.safeParse({ mcpStdio: { args: ['serve'] } }).success).toBe(false)
  expect(ResourceConnector.safeParse({ mcpHttpUrl: 'invalid' }).success).toBe(false)
  expect(ResourceInput.safeParse({ kind: 'database', label: 'reports', defaultAccess: 'read_only', uriOrPath: '' }).success).toBe(false)
})
