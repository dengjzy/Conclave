import { expect, it, vi } from 'vitest'
import { beginRender, control, dispatch } from '../../test/workbench-events'
import { node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { Node } from '@conclave/protocol'
import { NodeEditor } from './NodeEditor'

const editor = (row?: Node) => render(NodeEditor, { node: row, close: () => {}, saved: () => {} })

async function saveNode(row?: Node) {
  const client = wire()
  const saved = vi.fn()
  beginRender()
  render(NodeEditor, { node: row, close: () => {}, saved })
  const form = new FormData()
  form.set('name', row?.label ?? 'New node')
  const formData = vi.spyOn(globalThis, 'FormData').mockImplementation(function () { return form })
  try {
    dispatch(control('form', 'data-testid', 'node-form'), 'onSubmit', { preventDefault() {} })
  } finally { formData.mockRestore() }
  const params = client.sent.find(frame => frame.method === 'nodes.save')?.params
  const record = Node.parse(params)
  client.respond('nodes.save', record)
  await vi.waitFor(() => expect(client.sent.map(frame => frame.method)).toContain('nodes.list'))
  client.respond('nodes.list', [record])
  await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(record.id))
  return params
}

it('limits a new node to the active space by default', async () => {
  seedSpace()
  expect(await saveNode()).toMatchObject({ allowedSpaces: [space.id] })
})

it('preserves a registered node’s multiple allowed spaces', async () => {
  expect(await saveNode({ ...node, allowedSpaces: ['lab', 'private'] })).toMatchObject({ allowedSpaces: ['lab', 'private'] })
})

it('preserves an unrestricted node as unrestricted', async () => {
  expect(await saveNode({ ...node, allowedSpaces: null })).toMatchObject({ allowedSpaces: null })
})

it('preserves an SSH endpoint during an edit', () => {
  expect(editor(Node.parse({ ...node, transport: { kind: 'ssh', host: 'work.example', user: 'lab', port: 2222 } }))).toContain('work.example')
})

it('preserves an HTTP worker endpoint during an edit', () => {
  expect(editor(Node.parse({ ...node, transport: { kind: 'http', url: 'http://127.0.0.1:8766' } }))).toContain('http://127.0.0.1:8766')
})
