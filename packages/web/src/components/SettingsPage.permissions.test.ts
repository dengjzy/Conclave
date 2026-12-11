import { Environment, agentDescriptor, agentModeText, type AgentKind } from '@conclave/protocol'
import { isValidElement, type ComponentProps } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { render, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { setLocale, t } from '../i18n'
import { agentLabel } from '../labels'
import { defaultStartMode, startModes } from '../start-permissions'
import { usePreferences } from '../preferences'
import { ChatPicker } from './ChatPicker'
import { AgentIcon } from './icons'
import { SettingsPage } from './SettingsPage'

const { elements, capture } = vi.hoisted(() => {
  const elements: unknown[] = []
  return { elements, capture: <T>(element: T) => { elements.push(element); return element } }
})

vi.mock('react/jsx-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-runtime')>()
  return {
    ...runtime,
    jsx: (...args: Parameters<typeof runtime.jsx>) => capture(runtime.jsx(...args)),
    jsxs: (...args: Parameters<typeof runtime.jsxs>) => capture(runtime.jsxs(...args))
  }
})

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => capture(runtime.jsxDEV(...args)) }
})

const agents = ['claude', 'codex', 'cursor', 'antigravity'] as const

beforeEach(() => {
  wire(['antigravity-client-bypass'])
  useCore.setState({
    settingsSection: 'permissions',
    environment: Environment.parse({
      checks: agents.map((tool) => ({ tool, status: 'ok', version: '1.0.0', path: `/fixture/${tool}`, signedIn: true })),
      searchPath: [], checkedAt: 0
    }),
    chatSettings: { promptSuggestions: true, unattendedMode: 'acceptEdits', readHistory: false }
  })
})

function permissionsPage() {
  elements.length = 0
  return render(SettingsPage, {})
}

function picker(agent: AgentKind) {
  const element = elements.find((entry) => isValidElement<ComponentProps<typeof ChatPicker>>(entry) && entry.type === ChatPicker && entry.props.label === agentLabel(agent))
  if (!isValidElement<ComponentProps<typeof ChatPicker>>(element)) throw new Error(`Missing permission picker for ${agent}`)
  return element.props
}

function resetButton() {
  const element = elements.find((entry) => isValidElement<{ className?: string }>(entry) && entry.type === 'button' && entry.props.className?.includes('permissions-reset'))
  return isValidElement<{ onClick: () => void }>(element) ? element.props : undefined
}

it.each(['en', 'zh-CN'] as const)('renders two permission cards and an icon and large picker per installed agent (%s)', (locale) => {
  setLocale(locale)
  const html = permissionsPage()
  expect(html.match(/<section class="settings-card\b/g)).toHaveLength(2)
  expect(html.match(/class="settings-card\b/g)).toHaveLength(2)
  expect(html).not.toMatch(/<select\b/)
  expect(html).toContain(t('SettingsPage.permissionGlobalDefault'))
  expect(html).toContain(t('SettingsPage.permissionUnattendedGroup').replace('&', '&amp;'))
  expect(html).toContain('role="switch"')
  expect(html.match(/role="radiogroup"/g)).toHaveLength(2)
  expect(html).not.toContain('permissions-override-badge')
  expect(resetButton()).toBeUndefined()

  expect(html.match(/class="permissions-agent-row"/g)).toHaveLength(agents.length)
  expect(html.match(/class="chat-picker"/g)).toHaveLength(agents.length)
  const icons = elements.flatMap((entry) => isValidElement<ComponentProps<typeof AgentIcon>>(entry) && entry.type === AgentIcon ? [entry.props.agent] : [])
  expect(icons).toEqual([...agents])
  const rows = html.slice(html.indexOf('class="permissions-agent-list"'))
  expect(rows).not.toMatch(/默认权限|default permission/i)
  for (const agent of agents) {
    expect(html).toContain(`<strong>${agentLabel(agent)}</strong>`)
    expect(picker(agent)).toMatchObject({ label: agentLabel(agent), size: 'large', align: 'end', placement: 'below', value: '__inherit__' })
  }
})

it('keeps default permissions available without unattended or context settings', () => {
  useCore.setState({ chatSettings: { promptSuggestions: true } })
  const html = permissionsPage()
  expect(html.match(/class="settings-card\b/g)).toHaveLength(1)
  expect(html).toContain('Default permission mode')
  expect(html).not.toContain('Unattended runs &amp; context')
})

it('resolves inherited modes against agent capabilities and marks bypass', () => {
  const expectInherited = (agent: AgentKind, mode: string) => {
    const { options, value } = picker(agent)
    const text = agentModeText(agent, mode, 'en')
    expect(value).toBe('__inherit__')
    expect(options[0]).toEqual({
      value: '__inherit__', label: `Default (${text?.label ?? mode})`, description: 'Follows the global default above'
    })
    expect(options.map(({ value }) => value)).toEqual([...new Set(options.map(({ value }) => value))])
  }

  permissionsPage()
  for (const agent of agents) expectInherited(agent, defaultStartMode(agent, startModes(agent, undefined)))
  expectInherited('claude', 'ask')
  expectInherited('codex', 'acceptEdits')
  expectInherited('antigravity', 'auto')
  expect(picker('antigravity').options.slice(1).map(option => option.label)).toEqual(['Default', 'Accept Edits', 'Plan', 'Auto', 'Allow everything'])
  expect(picker('cursor').options.map(({ value }) => value)).not.toContain('bypass')

  usePreferences.setState({ globalDefaultPermission: 'bypass' })
  expect(permissionsPage()).toMatch(/data-tone="bypass".*aria-checked="true">Bypass<\/button>/s)
  expectInherited('codex', 'bypass')
  expect(picker('codex').tone).toBe('bypass')
  expectInherited('cursor', agentDescriptor('cursor').defaultStartMode)
  expect(picker('cursor').tone).toBeUndefined()
})

it('shows the inherited mode when a stored override is no longer supported', () => {
  usePreferences.setState({ globalDefaultPermission: 'plan', agentDefaultPermissions: { cursor: 'bypass' } })
  const html = permissionsPage()
  const plan = agentModeText('cursor', 'plan', 'en')
  if (!plan) throw new Error('Missing Cursor plan mode text')
  expect(html).toContain(plan.description)
  expect(html).toContain('>Custom</span>')
  expect(picker('cursor')).toMatchObject({ value: 'bypass', tone: 'plan', placeholder: plan.label })
})

it('saves a custom mode and clears overrides individually or all at once', () => {
  permissionsPage()
  picker('claude').onChange('plan')
  picker('codex').onChange('ask')
  expect(usePreferences.getState().agentDefaultPermissions).toEqual({ claude: 'plan', codex: 'ask' })
  const html = permissionsPage()
  expect(html.match(/class="permissions-override-badge">Custom<\/span>/g)).toHaveLength(2)
  expect(picker('claude')).toMatchObject({ value: 'plan', tone: 'plan' })
  expect(resetButton()).toBeDefined()

  picker('claude').onChange('__inherit__')
  expect(usePreferences.getState().agentDefaultPermissions).toEqual({ codex: 'ask' })
  expect(permissionsPage().match(/class="permissions-override-badge">Custom<\/span>/g)).toHaveLength(1)
  expect(picker('claude').value).toBe('__inherit__')
  picker('claude').onChange('plan')
  permissionsPage()

  const reset = resetButton()
  if (!reset) throw new Error('Missing reset all button')
  reset.onClick()
  expect(usePreferences.getState().agentDefaultPermissions).toEqual({})
  expect(usePreferences.getState().globalDefaultPermission).toBe('auto')
  expect(permissionsPage()).not.toContain('permissions-override-badge')
  expect(picker('claude').value).toBe('__inherit__')
  expect(picker('codex').value).toBe('__inherit__')
  expect(resetButton()).toBeUndefined()
})

it('keeps native Auto selectable on a Core with legacy permission modes', () => {
  wire(['chat-options'])
  permissionsPage()
  expect(picker('antigravity').options.slice(1).map(option => option.label)).toEqual(['Default', 'Accept Edits', 'Plan', 'Auto'])
  picker('antigravity').onChange('auto')
  expect(usePreferences.getState().agentDefaultPermissions.antigravity).toBe('auto')
})
