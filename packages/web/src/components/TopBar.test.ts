import { expect, it, vi } from 'vitest'
import { beginRender, control, dispatch } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, wire } from '../../test/workbench-fixture'
import { App } from '../App'
import { selectConversation, setSection, setSettingsOpen, useCore } from '../core-store'
import { setLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { TopBar } from './TopBar'

function header(drawerOpen = false, onToggleDrawer = () => {}) {
  beginRender()
  return render(TopBar, { drawerOpen, onToggleDrawer })
}

function app() {
  beginRender()
  return render(App, {})
}

function expectFooter(html: string, variant: 'sidebar' | 'corner') {
  expect(html.match(/data-testid="call-dock"/g)).toHaveLength(1)
  expect(html.match(/data-testid="open-settings"/g)).toHaveLength(1)
  expect(html).toContain(`data-variant="${variant}"`)
}

it('shows only admitted nodes and keeps legacy destinations out of the shell', () => {
  seedSpace()
  useCore.setState({ nodes: [node, { ...node, id: 'spare', status: 'offline' }, { ...node, id: 'private', allowedSpaces: ['other'] }] })
  const html = header()
  expect(html).toContain('1 online</span>')
  expect(html).not.toMatch(/nav-overview|nav-matters|nav-delivery|workbench-switcher|open-workspace-drawer/)
  dispatch(control('button', 'data-testid', 'node-switcher'), 'onClick')
  const menu = header()
  expect(menu).toContain('1/2')
  expect(menu).not.toContain('data-node-id="private"')
})

it('opens quick search and keeps creation in the expanded sidebar and Settings in the footer', () => {
  seedSpace()
  const html = header()
  expect(html).not.toMatch(/topbar-new-conversation|open-settings/)
  expect(html).not.toContain('topbar-brand')
  dispatch(control('button', 'aria-label', 'Workspace commands'), 'onClick')
  expect(useCore.getState()).toMatchObject({ fileQuickOpen: true, workspaceCommand: true })
})

it('toggles Terminal, Files and Ports from the utility toolbar', () => {
  seedSpace()
  wire(['ports'])
  useCore.setState({ terminals: [{ id: id(11), sessionId: 'pty', cwd: '/repo', title: 'Local shell', createdAt: 1 }] })
  const html = header()
  expect(html).toMatch(/data-testid="utility-toolbar".*class="toolbar-separator" aria-hidden="true".*class="topbar-node".*data-testid="topbar-live-grid"/)

  const panels = [
    ['terminal', 'terminalPanelOpen'],
    ['files', 'filesPanelOpen'],
    ['ports', 'portsPanelOpen']
  ] as const
  for (const [name, state] of panels) {
    const button = () => control('button', 'className', `tool-button topbar-utility statusbar-${name}`)
    expect(button()['aria-pressed']).toBe(false)
    dispatch(button(), 'onClick')
    expect(useCore.getState()[state]).toBe(true)
    header()
    expect(button()['aria-pressed']).toBe(true)
    dispatch(button(), 'onClick')
    expect(useCore.getState()[state]).toBe(false)
    header()
  }
})

it('localizes Lines, Branch Map and Nodes, including with the mobile sidebar open', () => {
  seedSpace()
  setLocale('zh-CN')
  let toggled = false
  const html = header(true, () => { toggled = true })
  expect(html).toContain('工作线')
  expect(html).toContain('分支图')
  expect(html).toContain('>节点</button>')
  expect(control('button', 'data-testid', 'nav-conversations')['aria-current']).toBe('page')
  dispatch(control('button', 'aria-label', '工作线侧栏'), 'onClick')
  expect(toggled).toBe(true)
  for (const page of ['map', 'nodes', 'conversations']) {
    dispatch(control('button', 'data-testid', `nav-${page}`), 'onClick')
    expect(useCore.getState().section).toBe(page)
    header()
    expect(control('button', 'data-testid', `nav-${page}`)['aria-current']).toBe('page')
  }
})

it('moves the desktop Lines footer to the corner and shows the TopBar creation button when the sidebar collapses', () => {
  seedSpace()
  const expanded = app()
  expect(expanded).toMatch(/<div class="sidebar"[^>]*>.*<footer class="statusbar" data-variant="sidebar"/)
  expectFooter(expanded, 'sidebar')
  expect(expanded).not.toContain('data-testid="topbar-new-conversation"')
  dispatch(control('button', 'className', 'icon-button topbar-sidebar-toggle'), 'onClick')
  const collapsed = app()
  expectFooter(collapsed, 'corner')
  expect(collapsed).toContain('data-testid="topbar-new-conversation"')
  dispatch(control('button', 'className', 'icon-button topbar-sidebar-toggle'), 'onClick')
  expectFooter(app(), 'sidebar')
})

it.each(['map', 'nodes', 'settings'] as const)('renders one corner footer on %s', (view) => {
  seedSpace()
  if (view === 'settings') setSettingsOpen(true, 'shortcuts')
  else setSection(view)
  const html = app()
  expect(html).not.toContain('data-testid="sidebar-new-conversation"')
  expectFooter(html, 'corner')
})

it('shows only the sidebar creation button when the mobile Lines drawer opens', () => {
  seedSpace()
  usePreferences.setState({ sidebarHidden: true })
  expect(header()).toContain('data-testid="topbar-new-conversation"')
  expect(header(true)).not.toContain('data-testid="topbar-new-conversation"')
})

it('places the footer inside the mobile Lines drawer when opened', () => {
  seedSpace()
  const mobile = Object.assign(window.matchMedia('(max-width: 900px)'), { matches: true })
  const matchMedia = vi.spyOn(window, 'matchMedia').mockReturnValue(mobile)
  try {
    expectFooter(app(), 'corner')
    dispatch(control('button', 'className', 'icon-button mobile-nav-bar'), 'onClick')
    const html = app()
    expect(html).toMatch(/data-drawer="open".*<footer class="statusbar" data-variant="sidebar"/)
    expectFooter(html, 'sidebar')
  } finally {
    matchMedia.mockRestore()
  }
})

it('toggles Live Grid even without an active Line and marks it pressed only on Lines', () => {
  seedSpace()
  header()
  const grid = () => control('button', 'data-testid', 'topbar-live-grid')
  expect(grid().className).toBe('button topbar-live-grid')
  expect(grid().disabled).toBe(false)
  expect(grid()['aria-pressed']).toBe(false)
  dispatch(grid(), 'onClick')
  expect(useCore.getState()).toMatchObject({ liveGridOpen: true, selectedConversationId: null })
  header()
  expect(grid()['aria-pressed']).toBe(true)
  setSection('nodes')
  header()
  expect(grid().disabled).toBe(true)
  expect(grid()['aria-pressed']).toBe(false)
  selectConversation(chat.id)
  expect(useCore.getState().liveGridOpen).toBe(false)
})
