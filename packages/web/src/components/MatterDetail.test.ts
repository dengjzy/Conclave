import { WorkflowDefinition } from '@conclave/protocol'
import { render, seedSpace, space, node, matter, run, trigger, resource, workflow, id } from '../../test/workbench-fixture'
import { expect, it } from 'vitest'
import { useCore } from '../core-store'
import { MatterDetail } from './MatterDetail'

const view = () => render(MatterDetail, { id: matter.id })

it("edits persisted title, body and stage in place", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Prepare release")
  expect(html).toContain("Collect evidence")
  expect(html).toContain("Draft")
  expect(html).toContain("Review")
  expect(html).toContain("Title")
  expect(html).toContain("Description")
  expect(html).not.toContain("No workflows")
})

it("lists scoped workflows and the launch action", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Release workflow")
  expect(html).toContain("workflow-select")
  expect(html).toContain("run-start")
  expect(html).toContain("Start")
  expect(html).toContain("Workflow runs")
  expect(html).not.toContain("No workflows")
})

it("disables launching when no workflows are available", () => {
  seedSpace()
  useCore.setState({ workflows: [] })
  const html = view()
  expect(html).toContain("No workflows")
  expect(html).toContain("run-start")
  expect(html).toContain("disabled")
  expect(html).toContain("Prepare release")
})

it("shows artifacts alongside the matter", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Artifacts")
  expect(html).toContain("No artifacts yet")
  expect(html).toContain("matter-inspector")
  expect(html).toContain("Prepare release")
})

it("keeps unrelated runs off the timeline", () => {
  seedSpace()
  useCore.setState({ runs: [{ ...run, matterId: id(33), workflowSnapshot: { ...workflow, name: 'Other run' } }] })
  const html = view()
  expect(html).toContain("Workflow runs")
  expect(html).toContain("Start")
  expect(html).toContain("Prepare release")
  expect(html).not.toContain("Other run")
  expect(html).not.toContain("Cancel run")
})

it("opens manual triggers attached to this matter", () => {
  seedSpace()
  const html = view()
  expect(html).toContain("Triggers")
  expect(html).toContain("Ship")
  expect(html).toContain("Run now")
  expect(html).toContain("checked")
})

it("does not offer other matters triggers", () => {
  seedSpace()
  useCore.setState({ triggers: [{ ...trigger, matterId: id(4) }] })
  const html = view()
  expect(html).toContain("Prepare release")
  expect(html).toContain("Workflow runs")
  expect(html).toContain("Start")
  expect(html).not.toContain("Triggers")
  expect(html).not.toContain("Ship")
})

it("shows disabled triggers without offering to fire them", () => {
  seedSpace()
  useCore.setState({ triggers: [{ ...trigger, enabled: false }] })
  const html = view()
  expect(html).toContain("Ship")
  expect(html).toContain("Triggers")
  expect(html).toContain("disabled")
  expect(html).toContain("Run now")
})

it("displays selected resources as editable associations", () => {
  seedSpace()
  useCore.setState({ matters: [{ ...matter, resourceIds: [resource.id] }] })
  const html = view()
  expect(html).toContain("Resources")
  expect(html).toContain("Release repo")
  expect(html).toContain("checked")
  expect(html).toContain("Prepare release")
})

it("uses saved custom field values for editable space fields", () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, fields: [{ key: 'board', label: 'Motherboard', type: 'text', required: true }] }], matters: [{ ...matter, customFields: { board: 'Atlas' } }] })
  const html = view()
  expect(html).toContain("Motherboard")
  expect(html).toContain("Atlas")
  expect(html).toContain("required")
  expect(html).toContain("Prepare release")
})

it("renders canonical select option values and localized labels", () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, fields: [{ key: 'team', label: 'Team', type: 'select', required: false, options: [{ value: 'fw', label: 'Firmware' }] }] }] })
  const html = view()
  expect(html).toContain("Team")
  expect(html).toContain("Firmware")
  expect(html).toContain("value=\"fw\"")
  expect(html).toContain("Draft")
})

it("exposes run-node-select and warns when linked resources live on another node", () => {
  seedSpace()
  useCore.setState({
    spaces: [{ ...space, defaultNodeId: 'remote-1' }],
    nodes: [
      { id: 'local', label: 'Local', transport: { kind: 'local' }, leaseMode: 'shared', maxConcurrency: 4, supportsAgentHost: true, allowedSpaces: null, sharedMountRoot: null, capabilities: [], mcpServices: [], idleProbe: null, status: 'online', lastSeenAt: null },
      { id: 'remote-1', label: 'Remote GPU', transport: { kind: 'ssh', host: 'gpu.local' }, leaseMode: 'shared', maxConcurrency: 4, supportsAgentHost: true, allowedSpaces: [space.id], sharedMountRoot: null, capabilities: [], mcpServices: [], idleProbe: null, status: 'online', lastSeenAt: null }
    ],
    matters: [{ ...matter, resourceIds: [resource.id] }]
  })
  const html = view()
  expect(html).toContain('run-node-select')
  expect(html).toContain('Remote GPU')
  expect(html).toContain('Local')
  expect(html).toContain('role="note"')
})

it('offers the configured remote host when the workbench default is local', () => {
  seedSpace()
  useCore.setState({
    nodes: [{ ...node, id: 'local', label: 'Local' }, node],
    workflows: [WorkflowDefinition.parse({
      ...workflow, steps: [{ kind: 'agent', key: 'run', title: 'Run', agent: { hostNodeId: node.id } }]
    })]
  })
  expect(view()).toContain('<option value="' + node.id + '" selected="">')
})
