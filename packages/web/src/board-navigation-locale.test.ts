import { afterEach, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { GlobalPage, LINE_PAGES, linePageLabel } from './workspace-tabs'

it('limits the workbench destinations to Sessions, Git Graph and Nodes', () => {
  expect(LINE_PAGES).toEqual(['conversations', 'map', 'nodes'])
})

it('localizes the English Sessions label', () => {
  expect(linePageLabel('conversations')).toBe('Sessions')
})

it('localizes the English map label', () => {
  expect(linePageLabel('map')).toBe('Git Graph')
})

it('localizes the Chinese navigation labels', () => {
  setLocale('zh-CN')
  expect(LINE_PAGES.map(linePageLabel)).toEqual(['会话', 'Git Graph', '节点'])
})

it('keeps route identifiers locale-independent', () => {
  setLocale('zh-CN')
  expect(GlobalPage.parse('nodes')).toBe('nodes')
  expect(GlobalPage.safeParse('节点').success).toBe(false)
})

afterEach(() => setLocale('en'))
