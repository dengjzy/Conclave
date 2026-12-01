import { render, seedSpace, matter, node, run, lease, id } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { MatterBoard } from './MatterBoard'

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
  expect(html).toContain("New matter")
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

it("shows actionable node health and active lease count", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Bench")
  expect(html).toContain("Online")
  expect(html).toContain("Active leases")
  expect(html).toContain("1")
  expect(html).toContain("data-status=\"online\"")
  expect(html).not.toContain("Release owner")
})

it("shows offline nodes without a stale active lease count", () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, status: 'offline' }], leases: [{ ...lease, status: 'released' }] })
  const html = view()
  expect(html).toContain("Bench")
  expect(html).toContain("Offline")
  expect(html).toContain("data-status=\"offline\"")
  expect(html).toContain("Prepare release")
  expect(html).not.toContain("Active leases")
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
  expect(html).toContain("Bench")
  expect(html).not.toContain("Waiting for approval")
  expect(html).not.toContain("Succeeded")
})
