import { expect, it, vi } from 'vitest'
import { SavedWorkbenchView, WorkbenchViewConfig, workbenchViewLayout, type WorkbenchViewSlot } from '@conclave/protocol'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { node, render, space } from '../../test/workbench-fixture'
import { WorkbenchViewEditor, type ViewDraft } from './WorkbenchViewEditor'

const config = WorkbenchViewConfig.parse({ query: { dataset: 'matters' }, layout: workbenchViewLayout('table'), slots: {
  meta: [{ field: { builtin: 'stage' }, render: 'stage' }, { field: { related: 'plannedChannels' }, render: 'tags' }],
  preview: [{ field: { related: 'publications' }, render: 'publications' }]
} })
const view = SavedWorkbenchView.parse({
  ...config, schemaVersion: 1, id: 'layout', spaceId: space.id, revision: 2, name: 'Release view', createdAt: 1, updatedAt: 2
})
function editor(options: { outdated?: boolean; draft?: ViewDraft } = {}) {
  const update = vi.fn<(draft: ViewDraft) => void>()
  const save = vi.fn<(copy: boolean) => void>()
  const reload = vi.fn()
  const html = render(WorkbenchViewEditor, {
    draft: options.draft ?? { name: view.name, config, source: view }, space, nodes: [node], recipes: [],
    busy: false, outdated: options.outdated ?? false, update, save, reload, close: () => {}, refresh: () => {}, remove: () => {}
  })
  return { html, update, save, reload }
}

it('edits the layout and cover ratio in the draft while retaining its saved revision', () => {
  const first = editor()
  dispatch(control('select', 'data-testid', 'saved-view-layout'), 'onChange', { target: { value: 'gallery' } })
  const [draft] = first.update.mock.calls[0] ?? []
  expect(draft).toMatchObject({ config: { layout: { kind: 'gallery', coverRatio: '16:9' } }, source: { revision: 2 } })
  beginRender()
  const second = editor({ draft })
  dispatch(control('select', 'data-testid', 'saved-view-cover-ratio'), 'onChange', { target: { value: '1:1' } })
  expect(second.update).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ layout: { kind: 'gallery', density: 'comfortable', coverRatio: '1:1' } }) }))
  expect(second.html).toContain('Default launch preset')
  expect(second.html).toContain('Edit with an agent')
})

it('reorders a metadata slot while leaving the preview slots in place', () => {
  const { update } = editor()
  const down = controls().find(entry => entry.type === 'button' && entry.props['aria-label'] === 'Move down' && entry.props.disabled === false)
  if (!down) throw new Error('Missing enabled move-down control')
  dispatch(down.props, 'onClick')
  const reordered: WorkbenchViewSlot[] = [...config.slots.meta].reverse()
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ config: { ...config, slots: { ...config.slots, meta: reordered } } }))
})

it('preserves the stale draft and offers load latest and save as on a revision conflict', () => {
  const { html, save } = editor({ outdated: true })
  expect(html).toContain('Load latest version')
  expect(html).toContain('Release view')
  expect(control('button', 'data-testid', 'saved-view-save').disabled).toBe(true)
  expect(control('button', 'data-testid', 'saved-view-save-as').disabled).toBe(false)
  dispatch(control('button', 'data-testid', 'saved-view-save-as'), 'onClick')
  expect(save).toHaveBeenCalledWith(true)
})
