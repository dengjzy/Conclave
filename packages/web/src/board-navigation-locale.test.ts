import { space, seedSpace, render } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { setLocale } from './i18n'
import { TopBar } from './components/TopBar'
import { MatterBoard } from './components/MatterBoard'
import { runStatusText } from './matter-board'

it("localizes board entry actions in English", () => {
  seedSpace()
  setLocale('en')
  const board = render(MatterBoard, {})
  expect(render(TopBar, { drawerOpen: false, onToggleDrawer() {} })).toContain('data-testid="topbar-new-conversation" aria-label="New conversation"')
  expect(board).toContain('All matters')
  expect(board).toContain('New conversation')
})

it("localizes board entry actions in Chinese", () => {
  seedSpace()
  setLocale('zh-CN')
  const board = render(MatterBoard, {})
  expect(render(TopBar, { drawerOpen: false, onToggleDrawer() {} })).toContain('data-testid="topbar-new-conversation" aria-label="新会话"')
  expect(board).toContain('全部事项')
  expect(board).toContain('新会话')
})

it("preserves user-defined titles across locale changes", () => {
  seedSpace()
  setLocale('zh-CN')
  const board = render(MatterBoard, {})
  expect(board).toContain(space.name)
  expect(board).toContain('Draft')
  expect(board).toContain('Prepare release')
})

it("localizes workflow wait conditions distinctly", () => {
  setLocale('en')
  expect(runStatusText('waiting_human')).toBe('Waiting for approval')
  expect(runStatusText('waiting_verification')).toBe('Needs verification')
})

it.each([
  ['queued', 'Queued', '排队中'],
  ['running', 'Running', '执行中'],
  ['waiting_peer', 'Waiting for peer', '等待协作者'],
  ['waiting_node', 'Waiting for node', '等待节点'],
  ['waiting_verification', 'Needs verification', '待核实'],
  ['waiting_human', 'Waiting for approval', '等待人工确认'],
  ['succeeded', 'Succeeded', '已完成'],
  ['failed', 'Failed', '失败'],
  ['cancelled', 'Cancelled', '已取消']
] as const)('switches the %s label without changing the persisted status', (status, en, zh) => {
  setLocale('zh-CN')
  expect(runStatusText(status)).toBe(zh)
  setLocale('en')
  expect(runStatusText(status)).toBe(en)
})
