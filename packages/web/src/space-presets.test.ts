import { afterEach, expect, it } from 'vitest'
import { WorkbenchTemplate } from '@conclave/protocol'
import { setLocale } from './i18n'
import { workbenchPresentation } from './workbench-presentation'

const legacy = WorkbenchTemplate.parse({ templateId: 'lab', name: 'Lab', builtin: false, pluginId: 'example.lab' })
afterEach(() => setLocale('zh-CN'))

it('derives a workspace layout from legacy manifests and keeps the built-in overview', () => {
  expect(workbenchPresentation(legacy)).toEqual({ home: 'operations', itemsLabel: '研发事项', itemsView: 'board' })
  expect(workbenchPresentation({ ...legacy, defaultTarget: 'directory', publishers: [{ id: 'web', name: 'Web', fields: [] }] }).home).toBe('editorial')
  expect(workbenchPresentation({ ...legacy, builtin: true }).home).toBeNull()
})

it('honors the presentation declared by the plugin and its localized collection label', () => {
  const template = WorkbenchTemplate.parse({ ...legacy, presentation: { home: 'editorial', itemsView: 'list', itemsLabel: '稿件', itemsLabelEn: 'Manuscripts' } })
  expect(workbenchPresentation(template)).toEqual({ home: 'editorial', itemsView: 'list', itemsLabel: '稿件' })
  setLocale('en')
  expect(workbenchPresentation(template).itemsLabel).toBe('Manuscripts')
})
