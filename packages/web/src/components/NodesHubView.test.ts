import { expect, it, vi } from 'vitest'
import { Node, type Terminal } from '@conclave/protocol'
import { beginRender, control, dispatch, mountEffect } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { nodeConnectionInfo, saveDefaultNode } from '../workspace-nodes'
import { NodesHubView } from './NodesHubView'
import { NodeCardActions } from './NodeCard'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'

it('isolates node cards by space and does not surface workflow queues', () => {
  seedSpace()
  const otherNode = { ...node, id: 'other', label: 'Private worker', allowedSpaces: ['other'] }
  useCore.setState({ nodes: [node, otherNode] })
  const html = render(NodesHubView, {})
  expect(html).toContain(node.label)
  expect(html).not.toContain('Run queue')
  expect(html).toContain('Test connection')
  expect(html).toContain('Connect node')
  expect(html).not.toContain('Private worker')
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

it('renders the current node with no held-lease indicator in both languages', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, defaultNodeId: node.id }] })
  const html = render(NodeQuickSwitcher, {})
  expect(html).toContain('Switch default node')
  expect(html).toContain(node.label)
  expect(html).not.toContain('data-held=')
  setLocale('zh-CN')
  expect(render(NodeQuickSwitcher, {})).toContain('切换工作台默认节点')
  expect(render(NodesHubView, {})).toContain('活动会话与终端')
})

it('shows a paired Core route without workflow controls', () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, transport: { kind: 'core', url: 'http://127.0.0.1:4444' } }] })
  const html = render(NodesHubView, {})
  expect(html).toContain('127.0.0.1:4444')
  expect(html).not.toMatch(/node-run-queue|Waiting for approval|run-gate-action/)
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

const buildNode = Node.parse({
  ...node, id: 'build-node', label: 'Build node', hasCredential: true, supportsAgentHost: true,
  transport: {
    kind: 'core', url: 'http://192.0.2.10:43551', fallbackUrls: ['http://127.0.0.1:43552'],
    sshTarget: { host: 'build-host', remotePort: 43551, manageTunnel: true }
  },
  activeUrl: 'http://127.0.0.1:43552', tunnelState: 'active'
})

function view() {
  beginRender()
  return render(NodesHubView, {})
}

it('lists federated nodes in the switcher and saves a Core selection without a hub footer', async () => {
  seedSpace()
  const client = wire(['core-node-federation'])
  useCore.setState({ nodes: [node, buildNode, { ...buildNode, id: 'test-node', label: 'Test node' }] })
  render(NodeQuickSwitcher, {})
  dispatch(control('button', 'data-testid', 'node-switcher'), 'onClick')
  beginRender()
  const html = render(NodeQuickSwitcher, {})
  expect(html).toContain('Build node')
  expect(html).toContain('Test node')
  expect(html).toContain('127.0.0.1:43552 → build-host')
  expect(html).not.toMatch(/node-switcher-footer|Nodes &amp; sessions|节点与会话/)
  dispatch(control('button', 'data-node-id', buildNode.id), 'onClick')
  expect(client.sent).toContainEqual(expect.objectContaining({ method: 'workbenchesV2.save', params: expect.objectContaining({ defaultNodeId: buildNode.id }) }))
  client.respond('workbenchesV2.save', { ...space, defaultNodeId: buildNode.id })
  await vi.waitFor(() => expect(useCore.getState().spaces[0]?.defaultNodeId).toBe(buildNode.id))
})

it('shows the active tunnel, fallback badge, direct address and managed tunnel status', () => {
  seedSpace()
  wire(['core-node-federation'])
  const direct = Node.parse({ ...buildNode, id: 'direct', label: 'Direct node', activeUrl: 'http://192.0.2.10:43551/' })
  useCore.setState({ nodes: [buildNode, direct], selectedNodeId: buildNode.id })
  setLocale('zh-CN')
  const html = view()
  expect(html).toContain('SSH 隧道 · 127.0.0.1:43552 → build-host')
  expect(html).toContain('直连 · 192.0.2.10:43551 · SSH 主机：build-host')
  expect(html).toContain('class="node-badge">备用地址</span>')
  expect(html).toContain('1 个备用地址')
  expect(html).toContain('隧道已保活')
  expect(control('button', 'data-testid', 'node-set-default').children).toBe('设为默认')
  expect(nodeConnectionInfo(direct)?.onFallback).toBe(false)
  useCore.setState({ nodes: [{ ...buildNode, tunnelState: 'error', tunnelError: 'SSH connection failed' }, direct] })
  expect(view()).toContain('隧道异常')
  expect(view()).toContain('SSH connection failed')
})

it('validates fallbacks inline and saves Core settings with the existing pairing token', async () => {
  seedSpace()
  const client = wire(['core-node-federation'])
  useCore.setState({ nodes: [buildNode], selectedNodeId: buildNode.id })
  view()
  dispatch(control('button', 'data-testid', 'node-edit'), 'onClick')
  const html = view()
  expect(html).toMatch(/class="modal-body space-form-body".*data-testid="node-core-fallbacks".*data-testid="node-core-ssh-host"/)
  expect(html).toContain('Leave blank to reuse the pairing token')
  expect(control('textarea', 'data-testid', 'node-core-fallbacks').value).toBe('http://127.0.0.1:43552')
  expect(control('details', 'className', 'node-ssh-section').open).toBe(true)
  expect(control('input', 'data-testid', 'node-core-token').required).toBe(false)

  const data = new FormData()
  data.set('name', buildNode.label)
  data.set('coreUrl', 'http://192.0.2.11:43551')
  data.set('fallbackUrls', '\nnot a Core URL')
  data.set('sshHost', ' build-host ')
  data.set('sshRemotePort', '43551')
  data.set('manageTunnel', 'on')
  data.set('supportsAgentHost', 'on')
  const formData = vi.spyOn(globalThis, 'FormData').mockImplementation(function () { return data })
  const submit = () => dispatch(control('form', 'data-testid', 'node-form'), 'onSubmit', { preventDefault() {} })
  try {
    submit()
    expect(view()).toContain('Line 2 is not a valid Core URL')
    expect(client.sent).toHaveLength(0)
    data.set('fallbackUrls', ' http://127.0.0.1:43552  \n\nhttp://127.0.0.1:43552/\nhttp://192.0.2.11:43551/')
    submit()
  } finally { formData.mockRestore() }
  const save = client.sent.find(frame => frame.method === 'nodes.save')?.params
  expect(save).toMatchObject({ id: buildNode.id, keepCredential: true, transport: {
    kind: 'core', url: 'http://192.0.2.11:43551', fallbackUrls: ['http://127.0.0.1:43552'],
    sshTarget: { host: 'build-host', remotePort: 43551, manageTunnel: true }
  } })
  for (const field of ['token', 'activeUrl', 'tunnelState', 'tunnelError', 'hasCredential']) expect(save).not.toHaveProperty(field)
  client.respond('nodes.save', buildNode)
  await vi.waitFor(() => expect(client.sent.map(frame => frame.method)).toContain('nodes.list'))
  client.respond('nodes.list', [buildNode])
  client.respond('terminals.list', [])
  await vi.waitFor(() => expect(view()).not.toContain('data-testid="node-form"'))
})

async function inspectionHtml(options: { remoteCommit?: string; localCommit?: string; pendingRestart?: boolean }) {
  seedSpace()
  const client = wire(['core-node-federation', 'node-connection-test'])
  useCore.setState({
    rpc: { ...client.rpc, commit: options.localCommit },
    nodes: [buildNode], selectedNodeId: buildNode.id
  })
  beginRender()
  render(NodesHubView, {})
  mountEffect(deps => deps[1] === buildNode.id)
  client.respond('nodes.inspect', {
    ...buildNode,
    core: {
      daemon: true, pty: true, serverVersion: '0.2.0', protocolVersion: 19, compatible: true, environment: null,
      ...(options.remoteCommit ? { commit: options.remoteCommit } : {}),
      ...(options.pendingRestart ? { pendingRestart: true } : {})
    }
  })
  let html = ''
  await vi.waitFor(() => {
    html = render(NodesHubView, {})
    expect(html).toContain('Core 0.2.0')
  })
  return html
}

it('shows the node commit and a soft difference when it is behind this core', async () => {
  const html = await inspectionHtml({ remoteCommit: 'def5678', localCommit: 'abc1234' })
  expect(html).toContain('Core 0.2.0 (def5678) · Protocol 19')
  expect(html).toContain('Version differs')
  expect(html).not.toContain('Incompatible Core protocol')
})

it('keeps the version line quiet when the node commit matches this core', async () => {
  const html = await inspectionHtml({ remoteCommit: 'abc1234', localCommit: 'abc1234' })
  expect(html).toContain('Core 0.2.0 (abc1234) · Protocol 19')
  expect(html).not.toContain('Version differs')
})

it('shows a pending restart and keeps the old version line for a node without a commit', async () => {
  const pending = await inspectionHtml({ remoteCommit: 'abc1234', pendingRestart: true })
  expect(pending).toContain('Restart pending')
  const legacy = await inspectionHtml({ pendingRestart: false })
  expect(legacy).toContain('Core 0.2.0 · Protocol 19')
  expect(legacy).not.toContain('Version differs')
  expect(legacy).not.toContain('Restart pending')
})
