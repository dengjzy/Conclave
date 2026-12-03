import { expect, it, vi } from 'vitest'
import { Matter, MatterMedia, Publication } from '@conclave/protocol'
import { control, dispatch } from '../../test/workbench-events'
import { matter, render, seedSpace, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { WorkbenchMatterDialog } from './WorkbenchMatterEdits'

const publication = Publication.parse({ id: 'site', channel: 'Example', status: 'draft' })
const media = MatterMedia.parse({ id: 'cover', kind: 'image', url: 'https://example.test/cover.png' })

it('refuses to overwrite a publication changed while its editor was open', async () => {
  seedSpace()
  const previous = Matter.parse({ ...matter, publications: [publication] })
  const client = wire()
  render(WorkbenchMatterDialog, { edit: { type: 'publication', matter: previous, entry: publication }, close: () => {} })
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  client.respond('matters.get', { ...previous, publications: [{ ...publication, status: 'scheduled' }], updatedAt: 3 })
  await vi.waitFor(() => expect(useCore.getState().error).toContain('This record has changed'))
  expect(client.sent.map(frame => frame.method)).toEqual(['matters.get'])
})

it('uses the latest matter timestamp and preserves concurrent edits to a different channel', async () => {
  seedSpace()
  const previous = Matter.parse({ ...matter, publications: [publication] })
  const other = Publication.parse({ id: 'other', channel: 'Other', status: 'review' })
  const client = wire()
  render(WorkbenchMatterDialog, { edit: { type: 'publication', matter: previous, entry: publication }, close: () => {} })
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  client.respond('matters.get', { ...previous, publications: [publication, other], updatedAt: 3 })
  await vi.waitFor(() => expect(client.sent.find(frame => frame.method === 'matters.save')?.params).toMatchObject({
    expectedUpdatedAt: 3, publications: [publication, other]
  }))
})

it('refuses to recreate a media reference removed while its editor was open', async () => {
  seedSpace()
  const previous = Matter.parse({ ...matter, media: [media] })
  const client = wire()
  render(WorkbenchMatterDialog, { edit: { type: 'media', matter: previous, entry: media }, close: () => {} })
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  client.respond('matters.get', { ...previous, media: [], updatedAt: 3 })
  await vi.waitFor(() => expect(useCore.getState().error).toContain('This record was deleted'))
  expect(client.sent.map(frame => frame.method)).toEqual(['matters.get'])
})
