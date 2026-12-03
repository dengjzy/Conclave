import { expect, it } from 'vitest'
import { beginRender, control, dispatch } from '../../test/workbench-events'
import { chat, id, matter, node, render, seedSpace } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { MobileDrawerNav, TopBar } from './TopBar'

function header() {
  beginRender()
  return render(TopBar, { drawerOpen: false, onToggleDrawer() {} })
}

it('shows only admitted nodes in the online count and keeps records in their own views', () => {
  seedSpace()
  useCore.setState({
    matters: [matter, { ...matter, id: id(11), stage: 'abandoned' }, { ...matter, id: id(12), spaceId: 'other' }],
    conversations: {
      [chat.id]: chat,
      [id(13)]: { ...chat, id: id(13), archivedAt: 10 },
      [id(14)]: { ...chat, id: id(14), workflowManaged: true },
      [id(15)]: { ...chat, id: id(15), spaceId: 'other' }
    },
    nodes: [node, { ...node, id: 'spare', status: 'offline' }, { ...node, id: 'private', allowedSpaces: ['other'] }]
  })
  const html = header()
  expect(html).toContain('Inbox &amp; matters')
  expect(html).toContain('1 online</span>')
  expect(html).not.toContain('Prepare release')
  expect(html).not.toContain('Side chat')
  dispatch(control('button', 'data-testid', 'node-switcher'), 'onClick')
  const menu = header()
  expect(menu).toContain('1/2')
  expect(menu).not.toContain('data-node-id="private"')
})

it('opens the search, new matter form and context configuration from the top bar', () => {
  seedSpace()
  header()
  dispatch(control('button', 'aria-label', 'Workspace commands'), 'onClick')
  expect(useCore.getState()).toMatchObject({ fileQuickOpen: true, workspaceCommand: true })
  const create = control('button', 'data-testid', 'topbar-create')
  expect(create['aria-label']).toBe('Create')
  dispatch(create, 'onClick')
  const menu = header()
  expect(menu).toContain('New conversation')
  expect(menu).not.toContain('nav-conversations')
  dispatch(control('button', 'data-testid', 'board-new-matter'), 'onClick')
  expect(useCore.getState().newMatterOpen).toBe(true)
  dispatch(control('button', 'aria-label', 'Workbench settings'), 'onClick')
  expect(useCore.getState().workspaceDrawerSection).toBe('workflow')
  expect(useCore.getState().workspaceDrawerOpen).toBe(true)
})

it('offers all four localized global destinations and chat history in the mobile drawer', () => {
  seedSpace()
  setLocale('zh-CN')
  expect(render(MobileDrawerNav, {})).toContain('切换空间')
  expect(control('nav')['aria-label']).toBe('工作台导航')
  expect(control('button', 'data-testid', 'nav-overview')['aria-current']).toBe('page')
  dispatch(control('button', 'data-testid', 'nav-matters'), 'onClick')
  expect(useCore.getState().section).toBe('matters')
  dispatch(control('button', 'data-testid', 'nav-conversations'), 'onClick')
  expect(useCore.getState().section).toBe('conversations')
  dispatch(control('button', 'data-testid', 'nav-nodes'), 'onClick')
  expect(useCore.getState().section).toBe('nodes')
  dispatch(control('button', 'data-testid', 'nav-delivery'), 'onClick')
  expect(useCore.getState().section).toBe('delivery')
})
