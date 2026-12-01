import { expect, it } from 'vitest'
import { roundtripResource } from '../test/workflow-roundtrip-fixture'

it('restores a named MCP connection', () => {
  const fields = { kind: 'database', connector: { mcpServerName: 'reporting' } }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('restores an stdio connector with argv and referenced environment keys', () => {
  const fields = { connector: { mcpStdio: { command: 'db-tool', args: ['--read-only'], envKeys: ['DB_URL'] } } }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('retains an HTTP connector URL', () => {
  const fields = { connector: { mcpHttpUrl: 'http://127.0.0.1:8765/mcp' } }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('retains allowlisted read-only tool arguments', () => {
  const fields = {
    connector: { readOnlyRules: [{ tool: 'query', args: { table: { allowedValues: ['issues'] } }, strictArgs: true }] }
  }
  expect(roundtripResource(fields)).toMatchObject(fields)
})
