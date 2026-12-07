import { afterEach, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { GlobalPage, LINE_PAGES, linePageLabel } from './workspace-tabs'

it('limits the workbench destinations to Lines, Branch Map and Nodes', () => {
  expect(LINE_PAGES).toEqual(['conversations', 'map', 'nodes'])
})

it('localizes the English Line label', () => {
  expect(linePageLabel('conversations')).toBe('Lines')
})

it('localizes the English map label', () => {
  expect(linePageLabel('map')).toBe('Branch Map')
})

it('localizes the Chinese Line and map labels', () => {
  setLocale('zh-CN')
  expect(LINE_PAGES.map(linePageLabel)).toEqual(['工作线', '分支图', '节点'])
})

it('keeps route identifiers locale-independent', () => {
  setLocale('zh-CN')
  expect(GlobalPage.parse('nodes')).toBe('nodes')
  expect(GlobalPage.safeParse('节点').success).toBe(false)
})

afterEach(() => setLocale('en'))
