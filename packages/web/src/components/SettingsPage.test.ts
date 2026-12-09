import { AGENT_COMPAT_BASELINE, agentReadiness, agentVersionDrift, Environment, initialAgentCliStatus, Node } from '@conclave/protocol'
import { expect, it, vi } from 'vitest'
import { beginRender, control, dispatch, mountEffect } from '../../test/workbench-events'
import { id, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { setSettingsOpen, useCore } from '../core-store'
import { currentInstalledAgents } from '../installed-agents'
import { TerminalPanel } from './TerminalPanel'
import { UtilityToolbar } from './StatusBar'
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

it.each([
  ['appearance', 'Appearance'], ['accounts', 'Accounts'], ['skills', 'Skills'],
  ['mcp', 'MCP'], ['plugins', 'Plugins'], ['debug', 'Debug']
])('uses the sidebar label instead of a visible heading for %s', (id, title) => {
  wire(['agent-accounts', 'skills-library', 'mcp-servers', 'plugins', 'wire-log'])
  useCore.setState({ settingsSection: id })
  beginRender()
  const html = render(SettingsPage, {})
  expect(control('button', 'data-testid', `settings-${id}`)['aria-current']).toBe('page')
  expect(html).not.toContain('settings-related')
  expect(html).not.toContain('settings-section-header')
  expect(html).toContain(`<section aria-labelledby="settings-${id}"><h2 id="settings-${id}" class="visually-hidden">${title}</h2>`)
})

it.each([
  ['shortcuts', 'Shortcuts', 'shortcuts'], ['notifications', 'Notifications', 'shortcuts'], ['about', 'About', 'shortcuts'],
  ['usage', 'Usage quota', 'usage'], ['history', 'Usage history', 'usage'],
  ['agents', 'Agents', 'agents'], ['run', 'Run', 'agents'], ['permissions', 'Permissions', 'agents'],
  ['conversation', 'Conversations', 'agents'], ['chat-commands', 'Chat commands', 'agents']
])('uses the selected sub-tab instead of a visible heading for %s', (id, title, category) => {
  const notification = globalThis.Notification
  vi.stubGlobal('Notification', { permission: 'default' })
  try {
    wire(['chat-commands'])
    useCore.setState({ settingsSection: category, chatSettings: { promptSuggestions: true, maxConcurrentAgents: 4 } })
    render(SettingsPage, {})
    dispatch(control('button', 'data-testid', `settings-option-${id}`), 'onClick')
    beginRender({ fresh: true })
    const html = render(SettingsPage, {})
    expect(html).not.toContain('settings-section-header')
    expect(html).toContain(`<section aria-labelledby="settings-${id}"><h2 id="settings-${id}" class="visually-hidden">${title}</h2>`)
    expect(control('button', 'data-testid', `settings-option-${id}`)['aria-current']).toBe('page')
  } finally { vi.stubGlobal('Notification', notification) }
})

it.each([['about', 'About'], ['appearance', 'Appearance']])('keeps the %s heading visible in search results', (id, title) => {
  useCore.setState({ settingsSection: 'shortcuts' })
  render(SettingsPage, {})
  dispatch(control('input', 'type', 'search'), 'onChange', { target: { value: id } })
  beginRender()
  const html = render(SettingsPage, {})
  expect(html).not.toContain('settings-related')
  expect(html).toContain(`<section aria-labelledby="settings-${id}"><header class="settings-section-header"><h2 id="settings-${id}">${title}</h2>`)
})

it('opens schedules directly only with the schedules capability', () => {
  setSettingsOpen(true, 'schedules')
  expect(render(SettingsPage, {})).toContain('data-section="appearance"')
  wire(['schedules'])
  const html = render(SettingsPage, {})
  expect(html).toContain('data-section="schedules"')
  expect(html).toContain('<section aria-labelledby="settings-schedules"><header class="settings-section-header"><h2 id="settings-schedules">Scheduled queue</h2>')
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

const localScan = Environment.parse({
  checks: [{ tool: 'opencode', status: 'ok', path: '/local/opencode', version: '2.0.29', signedIn: null }], searchPath: [], checkedAt: 1
})
const remoteScan = Environment.parse({
  checks: [{ tool: 'opencode', status: 'ok', path: '/remote/opencode', version: '2.0.30', signedIn: null }], searchPath: [], checkedAt: 2
})

it('checks the local environment and all CLI versions from the Agents toolbar', async () => {
  const client = wire(['environment', 'agent-cli-maintenance'])
  useCore.setState({ settingsSection: 'agents', environment: localScan })
  const html = render(SettingsPage, {})
  expect(html).toContain('Check for updates')
  expect(html).not.toContain('Local Agents')
  dispatch(control('button', 'data-testid', 'agents-check-updates'), 'onClick')
  expect(client.sent.map(({ method, params }) => ({ method, params }))).toEqual([
    { method: 'system.environment', params: { refresh: true } },
    { method: 'system.agentCliStatus', params: { refresh: true } }
  ])
  client.respond('system.environment', localScan)
  client.respond('system.agentCliStatus', [])
  await expect.poll(() => useCore.getState().environmentByNode.local).toEqual(localScan)
  expect(useCore.getState().environmentByNode.local).toBe(useCore.getState().environment)
})

it('renders a legacy duplicated native command only once and omits up-to-date copy', () => {
  wire(['environment', 'agent-cli-maintenance'])
  const command = '/local/opencode upgrade'
  const status = { ...initialAgentCliStatus('opencode'), phase: 'idle' as const, availability: 'current' as const, channel: 'native' as const, upgradeCommand: command, mendCommand: command }
  useCore.setState({ settingsSection: 'agents', environment: localScan, agentCli: { opencode: status } })
  const html = render(SettingsPage, {})
  expect(html.split(command)).toHaveLength(2)
  expect(html).not.toContain('At or above the latest stable version')
  expect(html.split('Check for updates')).toHaveLength(2)
})

it('switches Agent inventory and scopes refresh and upgrade to the selected node and space', async () => {
  seedSpace()
  const client = wire(['environment', 'agent-cli-maintenance', 'core-node-federation', 'node-agent-cli-maintenance'])
  const remote = Node.parse({ id: 'ubuntu-build', label: 'Ubuntu Build', transport: { kind: 'core', url: 'http://builder/' }, allowedSpaces: [space.id], status: 'online' })
  const status = { ...initialAgentCliStatus('opencode'), canUpgrade: true, availability: 'available' as const, currentVersion: '2.0.30', latestVersion: '2.0.31' }
  useCore.setState({ settingsSection: 'agents', nodes: [remote], environment: localScan })
  const local = render(SettingsPage, {})
  expect(local).toContain('data-testid="agent-node-switcher"')
  expect(local).toContain('/local/opencode')
  dispatch(control('button', 'children', remote.label), 'onClick')
  expect(useCore.getState().settingsAgentNodeId).toBe(remote.id)
  beginRender()
  const loading = render(SettingsPage, {})
  expect(loading).not.toContain('/local/opencode')
  expect(loading).not.toContain('Connectivity &amp; Health Doctor')
  dispatch(control('button', 'data-testid', 'agents-check-updates'), 'onClick')
  const scope = { nodeId: remote.id, spaceId: space.id }
  expect(client.sent.map(({ method, params }) => ({ method, params }))).toEqual([
    { method: 'system.environment', params: { refresh: true, ...scope } },
    { method: 'system.agentCliStatus', params: { refresh: true, ...scope } }
  ])
  client.respond('system.environment', remoteScan)
  client.respond('system.agentCliStatus', [status])
  await expect.poll(() => useCore.getState().agentCliByNode[remote.id]?.opencode).toEqual(status)
  expect(useCore.getState().environment).toEqual(localScan)
  expect(useCore.getState().agentCli).toEqual({})
  beginRender()
  const remoteHtml = render(SettingsPage, {})
  expect(remoteHtml).toContain('/remote/opencode')
  expect(remoteHtml).not.toContain('role="switch"')
  expect(remoteHtml).toContain('Upgrade all (1)')
  dispatch(control('button', 'children', 'Upgrade to v2.0.31'), 'onClick')
  expect(client.sent.at(-1)).toMatchObject({ method: 'system.upgradeAgentCli', params: { agent: 'opencode', ...scope } })
  const terminal = { id: id(19), sessionId: 'upgrade', cwd: '/tmp', title: 'Upgrade OpenCode', command: '/remote/opencode upgrade', createdAt: 0, ...scope }
  client.respond('system.upgradeAgentCli', { status: { ...status, phase: 'running', terminalId: terminal.id, revision: 1 }, terminal })
  await expect.poll(() => useCore.getState().terminals).toEqual([terminal])
  expect(useCore.getState().terminalPanelOpen).toBe(false)
  beginRender()
  expect(render(SettingsPage, {})).toContain('Upgrading 2.0.30 → 2.0.31…')
  dispatch(control('button', 'children', 'View log'), 'onClick')
  expect(useCore.getState()).toMatchObject({ activeTerminalId: null, terminalPanelOpen: false })
  beginRender()
  expect(render(SettingsPage, {})).toContain('data-testid="agent-cli-log-output"')
  expect(control('button', 'data-testid', 'agent-cli-log-toggle-opencode')['aria-expanded']).toBe(true)
  const unmount = mountEffect(deps => deps.includes(terminal.sessionId))
  expect(client.sent.at(-1)).toMatchObject({ method: 'sessions.attach', params: { sessionId: terminal.sessionId } })
  const buffer = '\x1b[0;32mstart\x1b[0m\r\nstep 1\r'
  const data = 'step 1\rstep 2\rcompleted\r\n'
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'sessions.data', params: { sessionId: terminal.sessionId, offset: 5 + buffer.indexOf('step 1'), data } }))
  client.respond('sessions.attach', { buffer, bufferStart: 5, endOffset: 5 + buffer.length, exited: false })
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'sessions.exit', params: { sessionId: terminal.sessionId, exitCode: 0 } }))
  await expect.poll(() => {
    beginRender()
    render(SettingsPage, {})
    return control('pre', 'data-testid', 'agent-cli-log-output').children
  }).toBe('start\ncompleted\n')
  beginRender()
  const withLog = render(SettingsPage, {})
  expect(withLog).toContain('/remote/opencode upgrade')
  expect(withLog).toContain('Succeeded (0)')
  dispatch(control('button', 'children', 'Collapse'), 'onClick')
  unmount?.()
  expect(client.sent.at(-1)).toMatchObject({ method: 'sessions.detach', params: { sessionId: terminal.sessionId } })
  beginRender()
  expect(render(SettingsPage, {})).not.toContain('data-testid="agent-cli-log-output"')
  expect(useCore.getState().terminalPanelOpen).toBe(false)
  expect(render(TerminalPanel, {})).not.toContain('Upgrade OpenCode')
  expect(render(UtilityToolbar, {})).not.toContain('statusbar-count')
})


it.each(['error', 'unchanged'] as const)('opens an inline log when an upgrade becomes %s and lets the user collapse it', (phase) => {
  wire(['environment', 'agent-cli-maintenance'])
  const terminal = { id: id(20), sessionId: 'upgrade', cwd: '/tmp', title: 'Upgrade OpenCode', command: '/local/opencode upgrade', createdAt: 0, maintenance: true }
  const status = { ...initialAgentCliStatus('opencode'), terminalId: terminal.id, phase: 'running' as const }
  useCore.setState({ settingsSection: 'agents', environment: localScan, terminals: [terminal], agentCli: { opencode: status } })
  expect(render(SettingsPage, {})).not.toContain('data-testid="agent-cli-log-output"')
  mountEffect(deps => deps[0] === 'running' && deps[1] === terminal.id)
  beginRender()
  useCore.setState({ agentCli: { opencode: { ...status, phase } } })
  render(SettingsPage, {})
  mountEffect(deps => deps[0] === phase && deps[1] === terminal.id)
  beginRender()
  expect(render(SettingsPage, {})).toContain('data-testid="agent-cli-log-output"')
  dispatch(control('button', 'data-testid', 'agent-cli-log-toggle-opencode'), 'onClick')
  beginRender()
  expect(render(SettingsPage, {})).not.toContain('data-testid="agent-cli-log-output"')
  expect(useCore.getState().terminalPanelOpen).toBe(false)
})
