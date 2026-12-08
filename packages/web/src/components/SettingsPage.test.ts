import { AGENT_COMPAT_BASELINE, agentReadiness, agentVersionDrift, Environment } from '@conclave/protocol'
import { expect, it } from 'vitest'
import { render, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { currentInstalledAgents } from '../installed-agents'
import { SettingsPage } from './SettingsPage'

it('keeps supported global preferences reachable without offering assembly or enterprise pages', () => {
  const { rpc } = wire()
  useCore.setState({
    settingsSection: 'shortcuts',
    rpc: { ...rpc, features: ['agent-accounts', 'model-providers', 'chat-commands', 'session-import', 'mcp-servers', 'skills-library', 'plugins', 'wire-log', 'assembly-hub', 'delivery-ledger', 'workspace-toolkits'] },
    chatSettings: { promptSuggestions: true, maxConcurrentAgents: 4, readHistory: true }
  })
  const html = render(SettingsPage, {})
  expect(html).toContain('<h1>Settings</h1>')
  for (const section of ['agents', 'accounts', 'model-providers', 'mcp', 'skills', 'plugins', 'usage', 'appearance', 'debug', 'shortcuts']) {
    expect(html).toContain(`data-testid="settings-${section}"`)
  }
  for (const section of ['permissions', 'run', 'chat-commands', 'session-import', 'schedules']) expect(html).toContain(`data-testid="settings-option-${section}"`)
  for (const section of ['nodes', 'resources', 'workflows', 'runtime', 'assembly', 'delivery', 'toolkits', 'tools']) expect(html).not.toContain(`data-testid="settings-${section}"`)
})

it.each([true, false])('advises on a newer CLI without blocking launch (server compatibility: %s)', (reported) => {
  const check = { tool: 'claude', status: 'ok', version: '3.1.0', path: '/fixture/claude', signedIn: true } as const
  const compat = agentVersionDrift(check.tool, check.version)
  const environment = Environment.parse({ checks: [
    { ...check, ...(reported ? { compatibility: { ...compat, verifiedVersion: '2.0.0' } } : {}) },
    { ...check, tool: 'codex', version: AGENT_COMPAT_BASELINE.codex.verifiedVersion }
  ], searchPath: [], checkedAt: 0 })
  useCore.setState({ settingsSection: 'agents', environment })
  const html = render(SettingsPage, {})
  expect(html).toContain(`Newer unverified · verified v${reported ? '2.0.0' : compat.verifiedVersion}`)
  expect(html.match(/Newer unverified/g)).toHaveLength(1)
  expect(html).toContain('Run pnpm agent:compat to check compatibility.')
  expect(currentInstalledAgents()).toContain(check.tool)
  expect(agentReadiness(check.tool, environment, [], [], {}).state).toBe('ready')
})
