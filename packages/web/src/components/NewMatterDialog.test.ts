import { beginRender, control, dispatch } from '../../test/workbench-events'
import { render, seedSpace, space, wire, resource } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { NewMatterDialog } from './MatterBoard'

const view = () => render(NewMatterDialog, {})

it("asks for a title and stage before creating", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("matter-title")
  expect(html).toContain("create-matter")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
})

it("does not submit blank titles", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("required")
  expect(html).toContain("disabled")
  expect(html).toContain("maxLength=\"200\"")
})

it("allows a first matter when a migrated space has no stages", () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, stages: [] }] })
  const html = view()
  expect(html).toContain("Open")
  expect(html).toContain("value=\"open\"")
  expect(html).toContain("create-matter")
  expect(html).not.toContain("Review")
})

it('submits the selected stage and space resource defaults with a trimmed title', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, resourceIds: [resource.id] }] })
  const client = wire()
  beginRender()
  view()
  dispatch(control('input', 'data-testid', 'matter-title'), 'onChange', { target: { value: '  Approval needed  ' } })
  dispatch(control('select'), 'onChange', { target: { value: 'review' } })
  beginRender()
  view()
  expect(control('button', 'data-testid', 'create-matter').disabled).toBe(false)
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  expect(client.sent).toHaveLength(1)
  expect(client.sent[0]?.method).toBe('matters.save')
  expect(client.sent[0]?.params).toMatchObject({ title: 'Approval needed', stage: 'review', spaceId: space.id, resourceIds: [resource.id] })
})
