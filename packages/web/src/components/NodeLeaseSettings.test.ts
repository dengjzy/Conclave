import { render, seedSpace, space, node, lease } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { NodeSettings } from './WorkflowSettings'

const view = () => render(NodeSettings, {})

it("shows held leases with the operator controls", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Release owner")
  expect(html).toContain("Bench")
  expect(html).toContain("active")
  expect(html).toContain("node-list")
})

it("keeps released leases out of the verification queue", () => {
  seedSpace()
  useCore.setState({ leases: [{ ...lease, status: 'released' }] })
  const html = view()
  expect(html).toContain("Bench")
  expect(html).toContain("node-new")
  expect(html).not.toContain("Release owner")
})

it("protects the built-in node from deletion", () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, id: 'local' }], leases: [] })
  const html = view()
  expect(html).toContain("local")
  expect(html).toContain("Edit")
  expect(html).toContain("Bench")
  expect(html).not.toContain("Delete")
})

it('renders a single default card, its probe, and only accessible standby nodes in the drawer', () => {
  seedSpace()
  useCore.setState({
    spaces: [{ ...space, defaultNodeId: node.id }],
    nodes: [node, { ...node, id: 'local', label: 'Local', allowedSpaces: null },
      { ...node, id: 'another', label: 'Other space', allowedSpaces: ['other'] }]
  })
  const html = render(NodeSettings, { drawer: true })
  expect(html.match(/data-testid="node-choice"/g)).toHaveLength(2)
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  expect(html).toContain('data-testid="node-test"')
  expect(html).toContain('Default node')
  expect(html).toContain('Standby')
  expect(html).not.toContain('Other space')
})
