import { expect, it } from 'vitest'
import { node, render, seedSpace, wire } from '../../test/workbench-fixture'
import { Node } from '@conclave/protocol'
import { NodeEditor } from './NodeEditor'

const editor = (row?: Node) => render(NodeEditor, { node: row, close: () => {}, saved: () => {} })

it('starts a local form when the Core has no federation', () => {
  seedSpace()
  expect(editor()).not.toContain('node-core-token')
  expect(editor()).toContain('node-name')
})

it('starts a pairing form when the Core advertises federation', () => {
  seedSpace()
  wire(['core-node-federation'])
  expect(editor()).toContain('node-core-url')
  expect(editor()).toMatch(/type="password"[^>]*required/)
})

it('does not offer a transport change for the local identity', () => {
  expect(editor({ ...node, id: 'local' })).not.toContain('SSH')
})

it('keeps an existing paired credential out of form serialization', () => {
  wire(['core-node-federation'])
  const html = editor(Node.parse({ ...node, transport: { kind: 'core', url: 'http://127.0.0.1:4444' }, hasCredential: true }))
  expect(html).toContain('node-core-token')
  expect(html).not.toMatch(/type="password"[^>]*required/)
})
