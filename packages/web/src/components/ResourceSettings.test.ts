import { expect, it } from 'vitest'
import { node, render, seedSpace, space } from '../../test/workbench-fixture'
import { Node } from '@conclave/protocol'
import { NodeEditor } from './NodeEditor'

const editor = (row?: Node) => render(NodeEditor, { node: row, close: () => {}, saved: () => {} })

it('limits a new node to the active space by default', () => {
  seedSpace()
  expect(editor()).toContain(`name="allowedSpaces" value="[&quot;${space.id}&quot;]"`)
})

it('preserves a registered node’s multiple allowed spaces', () => {
  expect(editor({ ...node, allowedSpaces: ['lab', 'private'] })).toContain('[&quot;lab&quot;,&quot;private&quot;]')
})

it('preserves an unrestricted node as unrestricted', () => {
  expect(editor({ ...node, allowedSpaces: null })).toContain('name="allowedSpaces" value="null"')
})

it('preserves an SSH endpoint during an edit', () => {
  expect(editor(Node.parse({ ...node, transport: { kind: 'ssh', host: 'work.example', user: 'lab', port: 2222 } }))).toContain('work.example')
})

it('preserves an HTTP worker endpoint during an edit', () => {
  expect(editor(Node.parse({ ...node, transport: { kind: 'http', url: 'http://127.0.0.1:8766' } }))).toContain('http://127.0.0.1:8766')
})
