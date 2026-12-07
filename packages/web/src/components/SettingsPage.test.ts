import { expect, it } from 'vitest'
import { render, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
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
