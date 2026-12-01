import { render, seedSpace, matter } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { SidebarMatters } from './MatterBoard'

const view = () => render(SidebarMatters, {})

it("offers quick-add alongside a board navigation action", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("new-matter")
  expect(html).toContain("Matters")
  expect(html).toContain("Filter by stage")
  expect(html).toContain("All stages")
})

it("marks the selected matter for accessibility", () => {
  seedSpace()
  useCore.setState({ selectedMatterId: matter.id })
  const html = view()
  expect(html).toContain("aria-current=\"true\"")
  expect(html).toContain("Prepare release")
  expect(html).toContain("Waiting for approval")
})

it("shows configured stages as filter choices", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("value=\"draft\"")
  expect(html).toContain("value=\"review\"")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
})

it("keeps archived titles out of the sidebar", () => {
  seedSpace()
  useCore.setState({ matters: [{ ...matter, archivedAt: 5 }] })
  const html = view()
  expect(html).toContain("Matters")
  expect(html).toContain("All stages")
  expect(html).not.toContain("Prepare release")
  expect(html).not.toContain("Waiting for approval")
})
