import { render, seedSpace, resource } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { ResourceSettings } from './WorkflowSettings'

const view = () => render(ResourceSettings, {})

it("lists database connections in their owning space", () => {
  seedSpace()
  useCore.setState({ resources: [{ ...resource, label: 'Inventory DB', kind: 'database', defaultAccess: 'read_only', uriOrPath: 'db://inventory' }] })
  const html = view()
  expect(html).toContain("Inventory DB")
  expect(html).toContain("database")
  expect(html).toContain("db://inventory")
  expect(html).toContain("resource-new")
  expect(html).toContain("resource-list")
})

it("identifies a directory beside its path", () => {
  seedSpace()
  useCore.setState({ resources: [{ ...resource, label: 'Reference docs', kind: 'directory', defaultAccess: 'read_only' }] })
  const html = view()
  expect(html).toContain("Reference docs")
  expect(html).toContain("directory")
  expect(html).toContain("/repo")
  expect(html).not.toContain("database")
})

it("exposes edit and delete for a configured repository", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Release repo")
  expect(html).toContain("Edit")
  expect(html).toContain("Delete")
  expect(html).toContain("git_repo")
})

it("offers creation with no inherited records after switching spaces", () => {
  seedSpace()
  useCore.setState({ resources: [] })
  const html = view()
  expect(html).toContain("resource-new")
  expect(html).toContain("resource-list")
  expect(html).not.toContain("Release repo")
  expect(html).not.toContain("Delete")
})
