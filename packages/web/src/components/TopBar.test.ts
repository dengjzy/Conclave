import { expect, it } from 'vitest'
import { beginRender, control, dispatch } from '../../test/workbench-events'
import { chat, node, render, seedSpace } from '../../test/workbench-fixture'
import { selectConversation, setSection, useCore } from '../core-store'
import { setLocale } from '../i18n'
import { TopBar } from './TopBar'

function header(drawerOpen = false, onToggleDrawer = () => {}) {
  beginRender()
  return render(TopBar, { drawerOpen, onToggleDrawer })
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

it('opens quick search, a free draft and settings directly', () => {
  seedSpace()
  header()
  dispatch(control('button', 'aria-label', 'Workspace commands'), 'onClick')
  expect(useCore.getState()).toMatchObject({ fileQuickOpen: true, workspaceCommand: true })
  dispatch(control('button', 'data-testid', 'topbar-new-conversation'), 'onClick')
  expect(useCore.getState()).toMatchObject({ conversationDraft: true, selectedConversationId: null })
  dispatch(control('button', 'data-testid', 'open-settings'), 'onClick')
  expect(useCore.getState()).toMatchObject({ settingsOpen: true })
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

it('toggles Live Grid even without an active Line and marks it pressed only on Lines', () => {
  seedSpace()
  header()
  const grid = () => control('button', 'data-testid', 'topbar-live-grid')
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
