import { WorkflowDefinition } from '@conclave/protocol'
import { render, seedSpace, space, trigger, resource, workflow, wire } from '../../test/workbench-fixture'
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

it("displays Peer Bus status in workflow summaries", () => {
  seedSpace()
  useCore.setState({
    workflows: [WorkflowDefinition.parse({ ...workflow, id: 'wf-peer', name: 'Peer team', spaceId: space.id, peerPolicy: { enabled: true, maxHops: 8 } })]
  })
  const html = view()
  expect(html).toContain("Peer team")
  expect(html).toContain("Peer Bus")
})

it('opens the drawer on the saved visual editor and keeps advanced JSON collapsed', () => {
  seedSpace()
  const { rpc } = wire()
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'workflow-completion-stage'] },
    workflows: [{ ...workflow, onSuccessStage: 'review' }]
  })
  const html = render(WorkflowSettings, { drawer: true })
  expect(html).toContain('data-testid="workflow-gate-prompt" value="Approve release?"')
  expect(html).toContain('<details class="workflow-advanced" data-testid="workflow-json">')
  expect(html).toContain('data-testid="workflow-success-stage"')
  expect(html).toContain('<option value="review" selected="">Review</option>')
  expect(render(WorkflowSettings, {})).not.toContain('data-testid="workflow-form"')
})

it('exposes scoped lane hosts and preserves the saved Peer Bus timeout', () => {
  seedSpace()
  useCore.setState({
    workflows: [WorkflowDefinition.parse({
      ...workflow, peerPolicy: { enabled: true, maxHops: 6, maxWallClockMs: 15000 },
      steps: [{ kind: 'parallel', key: 'team', title: 'Team', lanes: [
        { key: 'dev', title: 'Develop', agent: { hostNodeId: 'lab-node' } },
        { key: 'reviewer', title: 'Review', agent: {} }
      ] }]
    })]
  })
  const html = render(WorkflowSettings, { drawer: true })
  expect(html.match(/data-testid="workflow-lane-key"/g)).toHaveLength(2)
  expect(html.match(/data-testid="workflow-agent-node"/g)).toHaveLength(2)
  expect(html).toContain('15000')
  expect(html).not.toContain('data-testid="workflow-success-stage"')
})
