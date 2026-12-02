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

it('counts visible matters, free chats and online nodes only in this workbench', () => {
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
  expect(html).toContain('Matters<span class="workspace-nav-count">1</span>')
  expect(html).toContain('Conversations<span class="workspace-nav-count">1</span>')
  expect(html).toContain('1/2</span>')
})

it('opens the search, new matter form and context configuration from the top bar', () => {
  seedSpace()
  header()
  dispatch(control('button', 'aria-label', 'Search'), 'onClick')
  expect(useCore.getState().fileQuickOpen).toBe(true)
  dispatch(control('button', 'data-testid', 'board-new-matter'), 'onClick')
  expect(useCore.getState().newMatterOpen).toBe(true)
  dispatch(control('button', 'aria-label', 'Workbench configuration'), 'onClick')
  expect(useCore.getState().workspaceDrawerSection).toBe('workflow')
  expect(useCore.getState().workspaceDrawerOpen).toBe(true)
})

it('offers the same three localized destinations in the mobile drawer', () => {
  seedSpace()
  setLocale('zh-CN')
  expect(render(MobileDrawerNav, {})).toContain('切换工作台')
  expect(control('nav')['aria-label']).toBe('工作台导航')
  expect(control('button', 'data-testid', 'nav-matters')['aria-current']).toBe('page')
  dispatch(control('button', 'data-testid', 'nav-conversations'), 'onClick')
  expect(useCore.getState().section).toBe('conversations')
  dispatch(control('button', 'data-testid', 'nav-nodes'), 'onClick')
  expect(useCore.getState().section).toBe('nodes')
})
