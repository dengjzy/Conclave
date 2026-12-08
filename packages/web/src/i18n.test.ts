import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { MESSAGES } from './shared/messages'
import { getLocale, localized, messageSearchText, setLocale, t, tr, useLocale } from './i18n'
import { chatDayAndTime, reasonText } from './labels'
import { compact } from './stat-format'
import { WORKBENCH_PRESETS } from '@conclave/protocol'

const PLURAL = /\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g
const fields = (text: string) => [...new Set([...text.replace(PLURAL, '{$1}').matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort()
afterEach(() => setLocale('zh-CN'))

describe('message catalog', () => {
  it('has complete English text with the same parameters for every Chinese entry', () => {
    for (const [key, text] of Object.entries(MESSAGES)) {
      expect(text.zh.length, key).toBeGreaterThan(0)
      expect(text.en.length, key).toBeGreaterThan(0)
      expect(text.en, key).not.toMatch(/\p{Script=Han}/u)
      expect(fields(text.en), key).toEqual(fields(text.zh))
    }
  })

  it('formats English singular and plural forms, including zero', () => {
    setLocale('en')
    expect(t('chatTools.readFiles', { count: 1 })).toBe('Read 1 file')
    expect(t('chatTools.readFiles', { count: 2 })).toBe('Read 2 files')
    expect(t('chatTools.readFiles', { count: 0 })).toBe('Read 0 files')
    setLocale('zh-CN')
    expect(t('chatTools.readFiles', { count: 1 })).toBe('读取 1 个文件')
  })

  it('keeps the schedule and local source cleanup actions searchable or count-specific in both languages', () => {
    setLocale('en')
    expect(messageSearchText(t('SettingsPage.sectionSchedules'))).toContain('定时发送与续跑')
    expect(t('ProjectSessions.deleteVisible', { count: 3 })).toBe('Delete 3 shown')
    setLocale('zh-CN')
    expect(t('ProjectSessions.deleteVisible', { count: 3 })).toBe('删除当前显示的 3 条')
    expect(t('SessionImportSettings.hiddenSelected', { count: 2 })).toBe('其中 2 个不在当前筛选中')
  })

  it('keeps user values literal and escapes rich text without parsing HTML', () => {
    setLocale('en')
    const user = '中文 <script>{label}</script>'
    expect(t('ConversationActions.actionsForConversation', { value1: user })).toBe(`Actions for conversation “${user}”`)
    const rich = tr('ChatCommandSettings.save', { value1: createElement('kbd', null, '<Enter>') })
    expect(renderToStaticMarkup(createElement('button', null, rich))).toBe('<button>Save<kbd>&lt;Enter&gt;</kbd></button>')
  })
})

describe('live language changes', () => {
  it('updates presentation maps and arrays without changing their identity', () => {
    const table = localized(() => ({ pending: t('labels.pending') }))
    const list = localized(() => [t('labels.pending')])
    const tableReference = table
    expect(table.pending).toBe('未执行')
    setLocale('en')
    expect(table).toBe(tableReference)
    expect(Object.entries(table)).toEqual([['pending', 'Pending']])
    expect([...list]).toEqual(['Pending'])
    expect(reasonText('missing-repo', '')).toBe('Add a project first')
    setLocale('zh-CN')
    expect(list[0]).toBe('未执行')
  })

  it('notifies subscribers once per effective language change', () => {
    const seen: string[] = []
    const stop = useLocale.subscribe((state) => seen.push(state.locale))
    setLocale('en')
    setLocale('en')
    setLocale('zh-CN')
    stop()
    expect(seen).toEqual(['en', 'zh-CN'])
    expect(getLocale()).toBe('zh-CN')
  })

  it('localizes errors, dates, numbers, and search while keeping unknown details intact', () => {
    setLocale('en')
    expect(reasonText('missing-repo', 'internal')).toBe('Add a project first')
    expect(reasonText('unknown', '外部 {detail}')).toBe('外部 {detail}')
    const now = new Date(2026, 9, 20, 12).getTime()
    expect(chatDayAndTime(new Date(2025, 9, 19, 9, 5).getTime(), now)).toBe('Oct 19, 2025 09:05')
    expect(compact(10000)).toBe('10K')
    expect(messageSearchText('Appearance')).toContain('外观')
    expect(messageSearchText('外观')).toContain('Appearance')
  })

  it('keeps template instructions independent of display language', () => {
    const stages = WORKBENCH_PRESETS.map(preset => preset.stages)
    setLocale('en')
    expect(WORKBENCH_PRESETS[0]?.id).toBe('general')
    expect(WORKBENCH_PRESETS.map(preset => preset.stages)).toEqual(stages)
  })
})
