import { AGENT_COMPAT_BASELINE, agentReadiness, agentVersionDrift, Environment } from '@conclave/protocol'
import { expect, it, vi } from 'vitest'
import { beginRender, control, dispatch } from '../../test/workbench-events'
import { render, wire } from '../../test/workbench-fixture'
import { setSettingsOpen, useCore } from '../core-store'
import { currentInstalledAgents } from '../installed-agents'
import { SettingsPage } from './SettingsPage'

it('keeps supported global preferences reachable without offering assembly or enterprise pages', () => {
  const { rpc } = wire()
  vi.stubGlobal('Notification', { permission: 'default' })
  useCore.setState({
    settingsSection: 'shortcuts',
    rpc: { ...rpc, features: ['agent-accounts', 'model-providers', 'chat-commands', 'session-import', 'mcp-servers', 'skills-library', 'plugins', 'wire-log', 'assembly-hub', 'delivery-ledger', 'workspace-toolkits'] },
    chatSettings: { promptSuggestions: true, maxConcurrentAgents: 4, readHistory: true }
  })
  const html = render(SettingsPage, {})
  expect(html).toContain('<h1>Settings</h1>')
  for (const section of ['agents', 'accounts', 'mcp', 'skills', 'plugins', 'usage', 'appearance', 'debug', 'shortcuts']) {
    expect(html).toContain(`data-testid="settings-${section}"`)
  }
  const options = (markup: string) => Array.from(markup.matchAll(/data-testid="settings-option-([^"]+)"/g), match => match[1])
  expect(options(html)).toEqual(['shortcuts', 'notifications', 'about'])
  expect(html).toContain('Start a new session draft')
  expect(html).toContain('Ctrl+`')
  expect(html).toContain('<kbd>Esc</kbd>')
  for (const section of ['model-providers', 'nodes', 'resources', 'workflows', 'runtime', 'assembly', 'delivery', 'toolkits', 'tools', 'schedules', 'session-import', 'projects', 'support']) expect(html).not.toContain(`data-testid="settings-${section}"`)
  useCore.setState({ settingsSection: 'permissions' })
  expect(options(render(SettingsPage, {}))).toEqual(['agents', 'run', 'permissions', 'conversation', 'chat-commands'])
  useCore.setState({ settingsSection: 'usage' })
  expect(options(render(SettingsPage, {}))).toEqual(['usage', 'history'])
  vi.stubGlobal('Notification', undefined)
})

it('keeps General sub-tabs labeled without repeating visible headings except in search', () => {
  const notification = globalThis.Notification
  vi.stubGlobal('Notification', { permission: 'default' })
  try {
    useCore.setState({ settingsSection: 'shortcuts' })
    const view = () => { beginRender(); return render(SettingsPage, {}) }
    for (const [id, title] of [['shortcuts', 'Shortcuts'], ['notifications', 'Notifications'], ['about', 'About']]) {
      view()
      dispatch(control('button', 'data-testid', `settings-option-${id}`), 'onClick')
      const html = view()
      expect(html).not.toContain('settings-section-header')
      expect(html).toContain(`<section aria-labelledby="settings-${id}"><h2 id="settings-${id}" class="visually-hidden">${title}</h2>`)
      expect(control('button', 'data-testid', `settings-option-${id}`)['aria-current']).toBe('page')
    }
    dispatch(control('input', 'type', 'search'), 'onChange', { target: { value: 'about' } })
    const search = view()
    expect(search).not.toContain('settings-related')
    expect(search).toContain('<header class="settings-section-header"><h2 id="settings-about">About</h2>')
  } finally { vi.stubGlobal('Notification', notification) }
})

it('opens schedules directly only with the schedules capability', () => {
  setSettingsOpen(true, 'schedules')
  expect(render(SettingsPage, {})).toContain('data-section="appearance"')
  wire(['schedules'])
  const html = render(SettingsPage, {})
  expect(html).toContain('data-section="schedules"')
  expect(html).not.toContain('data-testid="settings-schedules"')
  expect(html).not.toContain('data-testid="settings-option-schedules"')
})

it('routes legacy support to About and session cleanup to the local project sessions view', () => {
  useCore.setState({ settingsSection: 'support', settingsOpen: true })
  const about = render(SettingsPage, {})
  expect(about).toContain('data-section="about"')
  expect(about).toContain('App version')
  expect(about).toContain('Client protocol version')
  expect(about).toContain('https://github.com/dengjzy/Conclave/issues/new')
  expect(about).not.toContain('Conclave core')
  setSettingsOpen(true, 'support')
  expect(useCore.getState().settingsSection).toBe('about')
  setSettingsOpen(true, 'session-import')
  expect(useCore.getState()).toMatchObject({ settingsOpen: false, settingsSection: null, section: 'nodes', projectSessionNodeId: 'local' })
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
  expect(agentReadiness(check.tool, environment, []).state).toBe('ready')
})
