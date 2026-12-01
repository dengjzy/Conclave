import { render, seedSpace, trigger, resource } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { WorkflowSettings } from './WorkflowSettings'

const view = () => render(WorkflowSettings, {})

it("shows both persisted workflow and trigger records", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Release workflow")
  expect(html).toContain("Ship")
  expect(html).toContain("Sign off")
  expect(html).toContain("manual")
  expect(html).toContain("workflow-list")
  expect(html).toContain("trigger-list")
})

it("labels a disabled trigger with its current workflow", () => {
  seedSpace()
  useCore.setState({ triggers: [{ ...trigger, enabled: false }] })
  const html = view()
  expect(html).toContain("Disabled")
  expect(html).toContain("Ship")
  expect(html).toContain("Release workflow")
  expect(html).toContain("manual")
})

it("isolates empty catalogs and leaves both creation paths available", () => {
  seedSpace()
  useCore.setState({ triggers: [], workflows: [] })
  const html = view()
  expect(html).toContain("workflow-new")
  expect(html).toContain("trigger-new")
  expect(html).not.toContain("Sign off")
  expect(html).not.toContain("Ship")
  expect(html).not.toContain("Release workflow")
})

it("displays watcher trigger source without exposing credentials", () => {
  seedSpace()
  useCore.setState({ triggers: [{ ...trigger, source: { kind: 'watcher', resourceId: resource.id } }] })
  const html = view()
  expect(html).toContain("watcher")
  expect(html).toContain("Ship")
  expect(html).toContain("Release workflow")
  expect(html).toContain("Sign off")
  expect(html).not.toContain("manual")
})
