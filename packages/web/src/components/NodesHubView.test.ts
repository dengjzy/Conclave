import { expect, it } from 'vitest'
import { WorkflowDefinition, type Terminal } from '@conclave/protocol'
import { chat, id, lease, matter, node, render, run, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { saveDefaultNode } from '../workspace-nodes'
import { NodesHubView } from './NodesHubView'
import { NodeCardActions } from './NodeCard'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'

it('isolates node cards, lease controls, and pending runs by space', () => {
  seedSpace()
  const otherNode = { ...node, id: 'other', label: 'Private worker', allowedSpaces: ['other'] }
  const otherRun = { ...run, id: id(11), spaceId: 'other' }
  useCore.setState({
    nodes: [node, otherNode], runs: [{ ...run, currentStepKey: 'review' }, otherRun],
    leases: [lease, { ...lease, id: id(12), runId: otherRun.id, holderLabel: 'Other owner' }]
  })
  const html = render(NodesHubView, {})
  expect(html).toContain(node.label)
  expect(html).toContain(matter.title)
  expect(html).toContain('Run queue')
  expect(html).toContain('Test connection')
  expect(html).toContain('Approve')
  expect(html).toContain('Step 1/1 · Sign off')
  expect(html).toContain(lease.holderLabel)
  expect(html).not.toContain('Private worker')
  expect(html).not.toContain('Other owner')
  expect(html).not.toContain(otherRun.id)
})

it('offers live sessions and terminals for the selected node in the active space', () => {
  seedSpace()
  const terminal: Terminal = {
    id: id(22), sessionId: 'pty', cwd: '/lab', title: 'Bench shell', createdAt: 1, nodeId: node.id, spaceId: space.id
  }
  useCore.setState({
    selectedNodeId: node.id,
    conversations: {
      [chat.id]: { ...chat, nodeId: node.id },
      [id(23)]: { ...chat, id: id(23), title: 'Local session' },
      [id(24)]: { ...chat, id: id(24), title: 'Outside session', nodeId: node.id, spaceId: 'private' }
    },
    terminals: [
      terminal,
      { ...terminal, id: id(25), title: 'Outside shell', spaceId: 'private' },
      { ...terminal, id: id(26), title: 'Ended shell', exited: true }
    ]
  })
  const html = render(NodesHubView, {})
  expect(html).toContain('Active sessions &amp; terminals (2)')
  expect(html).toContain(chat.title)
  expect(html).toContain(terminal.title)
  expect(html).toContain('node-resume-terminal')
  expect(html).not.toMatch(/Local session|Outside session|Outside shell|Ended shell/)
})

it('renders the current node with a held-lease indicator in both languages', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, defaultNodeId: node.id }], nodeOccupancy: { [node.id]: 1 } })
  const html = render(NodeQuickSwitcher, {})
  expect(html).toContain('Switch default node')
  expect(html).toContain(node.label)
  expect(html).toContain('data-held="true"')
  setLocale('zh-CN')
  expect(render(NodeQuickSwitcher, {})).toContain('切换工作台默认节点')
  expect(render(NodesHubView, {})).toContain('运行队列')
})

it('omits terminal runs and does not offer Gate approval for a paused agent', () => {
  seedSpace()
  useCore.setState({ runs: [{ ...run, status: 'succeeded' }] })
  expect(render(NodesHubView, {})).toContain('No active runs')
  useCore.setState({ runs: [{
    ...run, currentStepKey: 'agent',
    workflowSnapshot: WorkflowDefinition.parse({
      ...run.workflowSnapshot, steps: [{ kind: 'agent', key: 'agent', title: 'Prepare release', agent: {} }]
    })
  }] })
  const html = render(NodesHubView, {})
  expect(html).toContain('Waiting for approval')
  expect(html).not.toContain('run-gate-action')
})

it('saves the selected default using the active workbench configuration', async () => {
  seedSpace()
  const client = wire()
  const changing = saveDefaultNode(space, node.id)
  const params = client.sent.find(frame => frame.method === 'workbenchesV2.save')?.params
  expect(params).toMatchObject({ id: space.id, defaultNodeId: node.id, stages: space.stages })
  client.respond('workbenchesV2.save', { ...space, defaultNodeId: node.id })
  await changing
  expect(useCore.getState().spaces.find(row => row.id === space.id)?.defaultNodeId).toBe(node.id)
})

it('enables connection testing only on cores advertising node-connection-test', () => {
  seedSpace()
  const { rpc } = wire()
  const olderCore = render(NodeCardActions, { node })
  expect(olderCore).toContain('disabled=""')
  expect(olderCore).toContain('This core version does not support connection tests.')
  useCore.setState({ rpc: { ...rpc, features: [...rpc.features, 'node-connection-test'] } })
  const capableCore = render(NodeCardActions, { node })
  expect(capableCore).toContain('Test connection')
  expect(capableCore).not.toContain('disabled=""')
})
