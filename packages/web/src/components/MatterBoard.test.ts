import { render, seedSpace, space, matter, node, run, lease, id } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { MatterBoard } from './MatterBoard'
import { NodesHubView } from './NodesHubView'
import { TopBar } from './TopBar'

const view = () => render(MatterBoard, {})

it("groups unarchived matters by configured stages", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Release lab")
  expect(html).toContain("Prepare release")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("<small>1</small>")
  expect(html).toContain("<small>0</small>")
  expect(html).not.toContain("Release workflow")
})

it("keeps newly configured empty stages on the board", () => {
  seedSpace()
  useCore.setState({ matters: [] })
  const html = view()
  expect(html).toContain("Release lab")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("data-testid=\"conversation-new\"")
  expect(render(TopBar, { drawerOpen: false, onToggleDrawer() {} })).toContain('data-testid="topbar-new-conversation" aria-label="New conversation"')
  expect(html).not.toContain("Prepare release")
})

it("keeps a historical stage visible after the space was reconfigured", () => {
  seedSpace()
  useCore.setState({ matters: [{ ...matter, stage: 'imported', title: 'Migrated item' }] })
  const html = view()
  expect(html).toContain("imported")
  expect(html).toContain("Migrated item")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("<small>1</small>")
  expect(html).not.toContain("Prepare release")
})

it("excludes archived matters and their orphan stages", () => {
  seedSpace()
  useCore.setState({ matters: [{ ...matter, archivedAt: 0, stage: 'retired' }] })
  const html = view()
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("<small>0</small>")
  expect(html).toContain("Release lab")
  expect(html).not.toContain("retired")
  expect(html).not.toContain("Prepare release")
})

it("does not render records loaded for a different space", () => {
  seedSpace()
  useCore.setState({ matters: [matter, { ...matter, id: id(21), title: 'Private brief', spaceId: 'private', stage: 'published' }] })
  const html = view()
  expect(html).toContain("Prepare release")
  expect(html).toContain("Release lab")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("<small>1</small>")
  expect(html).not.toContain("Private brief")
  expect(html).not.toContain("published")
})

it("shows actionable node health and active lease count in the nodes view", () => {
  seedSpace()
  useCore.setState({ nodeOccupancy: { [node.id]: 1 } })
  const html = render(NodesHubView, {})
  expect(html).toContain("Bench")
  expect(html).toContain("Online")
  expect(html).toContain("Lease held")
  expect(html).toMatch(/Shared · 1\/\d+ leases/)
  expect(html).toContain('data-status="online"')
  expect(view()).not.toContain("Release owner")
})

it("shows offline nodes without a stale active lease count", () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, status: 'offline' }], leases: [{ ...lease, status: 'released' }] })
  const html = render(NodesHubView, {})
  expect(html).toContain("Bench")
  expect(html).toContain("Offline")
  expect(html).toContain('data-status="offline"')
  expect(view()).toContain("Prepare release")
  expect(html).toContain("No active conversations or terminals on this node in this space.")
  expect(html).not.toContain("Lease held")
  expect(html).not.toContain("Online")
})

it("renders textual live run status beside its matter", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("data-status=\"waiting_human\"")
  expect(html).toContain("Waiting for approval")
  expect(html).toContain("matter-row")
  expect(html).toContain("Prepare release")
  expect(html).toContain("Release lab")
  expect(html).not.toContain("Succeeded")
})

it("keeps a completed run out of active matter badges", () => {
  seedSpace()
  useCore.setState({ runs: [{ ...run, status: 'succeeded' }] })
  const html = view()
  expect(html).toContain("Prepare release")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).not.toContain("matter-host")
  expect(html).not.toContain("Waiting for approval")
  expect(html).not.toContain("Succeeded")
})

it("normalizes migrated pending matters into the first space stage and tucks abandoned items into a toggle", () => {
  seedSpace()
  useCore.setState({
    matters: [
      { ...matter, stage: 'pending', title: 'Migrated open' },
      { ...matter, id: id(22), stage: 'abandoned', title: 'Cancelled work' }
    ]
  })
  const html = view()
  expect(html).toContain('Migrated open')
  expect(html).not.toContain('<h2>pending</h2>')
  expect(html).not.toContain('<h2>abandoned</h2>')
  expect(html).not.toContain('Cancelled work')
  expect(html).toContain('Cancelled (1)')
})

it("marks the space default execution node across multiple nodes", () => {
  seedSpace()
  useCore.setState({
    spaces: [{ ...space, defaultNodeId: node.id }],
    nodes: [
      node,
      { ...node, id: 'ssh-worker', label: 'SSH Worker', transport: { kind: 'ssh', host: 'gpu.local' }, status: 'online' }
    ]
  })
  const html = render(NodesHubView, {})
  expect(html).toContain('Current default')
  expect(html).toContain('Bench')
  expect(html).toContain('SSH Worker')
  expect(html).toContain('node-badge node-default')
})

it("shows pending Gates alongside their matter and counts approvals once per matter", () => {
  seedSpace()
  useCore.setState({ runs: [run, { ...run, id: id(15), currentStepKey: 'review' }] })
  const html = view()
  expect(html).toContain('Needs approval 1')
  expect(html).toContain('Sign off')
  expect(html).toContain('>Approve</button>')
})

it('groups a legacy in-progress matter under the custom stage assigned that meaning', () => {
  seedSpace()
  useCore.setState({
    spaces: [{ ...space, stages: [{ key: 'assemble', title: 'Assembly', semantic: 'running' }] }],
    matters: [{ ...matter, stage: 'running' }]
  })
  const html = render(MatterBoard, {})
  expect(html).toContain('data-stage="assemble"')
  expect(html).not.toContain('data-stage="running"')
  expect(html).toContain(matter.title)
})
