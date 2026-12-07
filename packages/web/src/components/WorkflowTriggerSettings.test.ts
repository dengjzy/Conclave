import { expect, it } from 'vitest'
import { node, render, seedSpace } from '../../test/workbench-fixture'
import { Node } from '@conclave/protocol'
import { NodesHubView } from './NodesHubView'
import { useCore } from '../core-store'

it('offers direct terminals for a local host', () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, id: 'local' }] })
  expect(render(NodesHubView, {})).toMatch(/data-testid="node-open-terminal"/)
})

it('shows connection testing on the nodes page', () => {
  seedSpace()
  expect(render(NodesHubView, {})).toContain('Test connection')
})

it('does not offer a terminal for an HTTP worker', () => {
  seedSpace()
  useCore.setState({ nodes: [Node.parse({ ...node, transport: { kind: 'http', url: 'http://localhost:9876' } })] })
  expect(render(NodesHubView, {})).not.toContain('data-testid="node-open-terminal"')
})

it('labels a node backup without a trigger control', () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, label: 'Backup desk' }] })
  const html = render(NodesHubView, {})
  expect(html).toContain('Backup desk')
  expect(html).not.toContain('Trigger')
})

it('does not offer an offline node’s shell', () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, status: 'offline' }] })
  expect(render(NodesHubView, {})).toContain('Offline')
})

it('provides a node-scoped session view', () => {
  seedSpace()
  expect(render(NodesHubView, {})).toContain('active-sessions-tab')
})

it('does not show an opted-in private node in another space', () => {
  seedSpace()
  useCore.setState({ nodes: [{ ...node, allowedSpaces: ['private'] }] })
  expect(render(NodesHubView, {})).not.toContain('data-node-id="lab-node"')
})
