import { expect, it } from 'vitest'
import { render, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { SettingsPage } from './SettingsPage'

it('keeps supported global preferences reachable when workspace catalogs move to the drawer', () => {
  const { rpc } = wire()
  useCore.setState({
    settingsSection: 'projects',
    rpc: { ...rpc, features: ['agent-accounts', 'model-providers', 'chat-commands', 'session-import', 'mcp-servers', 'skills-library', 'plugins', 'wire-log'] },
    chatSettings: { promptSuggestions: true, maxConcurrentAgents: 4, readHistory: true }
  })
  const html = render(SettingsPage, {})
  expect(html).toContain('<h1>Settings</h1>')
  for (const section of ['agents', 'accounts', 'model-providers', 'permissions', 'run', 'chat-commands', 'session-import', 'mcp', 'skills', 'plugins', 'usage', 'history', 'appearance', 'debug', 'schedules']) {
    expect(html).toContain(`data-testid="settings-${section}"`)
  }
  for (const section of ['nodes', 'resources', 'workflows']) expect(html).not.toContain(`data-testid="settings-${section}"`)
})
