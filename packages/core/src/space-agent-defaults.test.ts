import { expect, it } from 'vitest'
import { roundtripSpace } from '../test/workflow-roundtrip-fixture'

it('retains an active account preference per agent', () => {
  const fields = { agentAccounts: { claude: 'studio', codex: 'eng' } }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains a selected default agent', () => {
  const fields = { defaultAgent: 'claude' }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains an explicit empty MCP list', () => {
  const fields = { mcpServers: [] }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})

it('retains named global MCP selections', () => {
  const fields = { mcpServers: ['reporting-db'] }
  expect(roundtripSpace(fields)).toMatchObject(fields)
})
