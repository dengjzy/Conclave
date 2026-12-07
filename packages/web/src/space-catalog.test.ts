import { wire, seedSpace, id, space, chat, node } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { activeSpaceSnapshot, refreshSpace, saveWorkbench, switchSpace, useCore } from './core-store'
import { usePreferences } from './preferences'

const state = useCore.getState
const terminal = { id: id(70), sessionId: 'session-70', cwd: '/repo', title: 'Space shell', createdAt: 1, spaceId: space.id }

function paired() { return wire(['core-node-federation']) }
function reply(client: ReturnType<typeof wire>, nodes = [node], terminals = [terminal]) {
  client.respond('nodes.list', nodes)
  if (client.sent.some(frame => frame.method === 'terminals.list')) client.respond('terminals.list', terminals)
}

it('makes only active calls on a paired Core', async () => {
  seedSpace()
  const client = paired()
  const pending = refreshSpace()
  expect(client.sent.map(frame => [frame.method, frame.params])).toEqual([['nodes.list', { spaceId: space.id }], ['terminals.list', { spaceId: space.id }]])
  reply(client)
  await pending
})

it('does not require federation for the local Node catalog', async () => {
  seedSpace()
  const client = wire()
  const pending = refreshSpace()
  expect(client.sent.map(frame => frame.method)).toEqual(['nodes.list'])
  reply(client)
  await pending
})

it('loads nodes from the current Core with the proper scope', async () => {
  seedSpace()
  const client = wire()
  const pending = refreshSpace()
  expect(client.sent[0]?.params).toEqual({ spaceId: space.id })
  reply(client, [{ ...node, label: 'Updated node' }])
  await pending
  expect(state().nodes[0]?.label).toBe('Updated node')
})

it('clears cached nodes when the next snapshot is empty', async () => {
  seedSpace()
  const client = wire()
  const pending = refreshSpace()
  reply(client, [])
  await pending
  expect(state().nodes).toEqual([])
})

it('retains the last good nodes after a malformed response', async () => {
  seedSpace()
  const client = wire()
  const pending = refreshSpace()
  client.respond('nodes.list', [{ ...node, status: 'obsolete' }])
  await pending
  expect(state().nodes).toEqual([node])
  expect(state().error).toBeTruthy()
})

it('loads scoped terminals from a paired Core', async () => {
  seedSpace()
  const client = paired()
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(state().terminals).toEqual([terminal])
})

it('keeps local terminals without a paired Core', async () => {
  seedSpace()
  const client = wire()
  useCore.setState({ terminals: [terminal] })
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(state().terminals).toEqual([terminal])
})

it('retains terminals after a malformed terminal result', async () => {
  seedSpace()
  const client = paired()
  useCore.setState({ terminals: [terminal] })
  const pending = refreshSpace()
  client.respond('nodes.list', [node])
  client.respond('terminals.list', [{ ...terminal, sessionId: 42 }])
  await pending
  expect(state().terminals).toEqual([terminal])
})

it('clears closed terminals on the next paired snapshot', async () => {
  seedSpace()
  const client = paired()
  useCore.setState({ terminals: [terminal], activeTerminalId: terminal.id })
  const pending = refreshSpace()
  reply(client, [node], [])
  await pending
  expect(state()).toMatchObject({ terminals: [], activeTerminalId: null })
})

it('tracks the active terminal by ID rather than by snapshot order', async () => {
  seedSpace()
  const other = { ...terminal, id: id(71) }
  useCore.setState({ terminals: [other, terminal], activeTerminalId: terminal.id })
  const client = paired()
  const pending = refreshSpace()
  reply(client, [node], [terminal, other])
  await pending
  expect(state().activeTerminalId).toBe(terminal.id)
})

it('preserves the terminal tab still present after refresh', async () => {
  seedSpace()
  const client = paired()
  const tab = { kind: 'terminal', id: terminal.id } as const
  usePreferences.setState({ workspaceTabs: { [space.id]: { page: 'conversations', tabs: [tab], active: `terminal:${terminal.id}` } } })
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(usePreferences.getState().workspaceTabs[space.id]?.tabs).toEqual([tab])
})

it('drops a saved terminal tab only if it is absent in the scoped snapshot', async () => {
  seedSpace()
  const client = paired()
  const line = { kind: 'conversation', id: chat.id } as const
  usePreferences.setState({ workspaceTabs: { [space.id]: { page: 'conversations', tabs: [{ kind: 'terminal', id: terminal.id }, line], active: null } } })
  const pending = refreshSpace()
  reply(client, [node], [])
  await pending
  expect(usePreferences.getState().workspaceTabs[space.id]?.tabs).toEqual([line])
})

it('restores a saved active Line when nodes finish loading', async () => {
  seedSpace()
  const client = wire()
  usePreferences.setState({ workspaceTabs: { [space.id]: { page: 'conversations', tabs: [{ kind: 'conversation', id: chat.id }], active: `conversation:${chat.id}` } } })
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(state().selectedConversationId).toBe(chat.id)
})

it('falls back to the only known space instead of requesting an unknown scope', async () => {
  seedSpace()
  usePreferences.setState({ activeSpaceId: 'unknown' })
  const client = wire()
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(client.sent[0]?.params).toEqual({ spaceId: space.id })
})

it('prefers the default space if an old preference no longer resolves', async () => {
  seedSpace()
  usePreferences.setState({ activeSpaceId: 'unknown' })
  useCore.setState({ spaces: [space, { ...space, id: 'default' }] })
  expect(activeSpaceSnapshot().space.id).toBe('default')
})

it('does not apply a stale scope response after switching away', async () => {
  seedSpace()
  const client = wire()
  useCore.setState({ spaces: [space, { ...space, id: 'other' }] })
  const pending = refreshSpace()
  const next = wire()
  switchSpace('other')
  reply(client)
  await pending
  expect(state().nodes).toEqual([])
  expect(next.sent[0]?.params).toEqual({ spaceId: 'other' })
  reply(next, [])
})

it('does not apply replies from a replaced connection', async () => {
  seedSpace()
  const first = wire()
  const pending = refreshSpace()
  const second = wire()
  reply(first, [])
  await pending
  expect(state()).toMatchObject({ rpc: second.rpc, nodes: [node] })
})

it('keeps a newer refresh from being overwritten by a slower one', async () => {
  seedSpace()
  const client = wire()
  const first = refreshSpace()
  const second = refreshSpace()
  reply(client, [{ ...node, label: 'New' }])
  await second
  const stale = client.sent[0]
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: stale?.id, result: [node] }))
  await first
  expect(state().nodes[0]?.label).toBe('New')
})

it('makes no calls without a connection', async () => {
  seedSpace()
  await refreshSpace()
  expect(state()).toMatchObject({ nodes: [node], error: null, rpc: null })
})

it('saves a new space without changing the active space', async () => {
  seedSpace()
  const client = wire()
  const save = saveWorkbench('new', { name: 'New Space' })
  client.respond('workbenchesV2.save', { ...space, id: 'new', name: 'New Space' })
  await save
  expect(state().spaces.map(row => row.id)).toEqual([space.id, 'new'])
  expect(usePreferences.getState().activeSpaceId).toBe(space.id)
})

it('retains other spaces on an acknowledged update', async () => {
  seedSpace()
  const client = wire()
  useCore.setState({ spaces: [space, { ...space, id: 'other' }] })
  const save = saveWorkbench(space.id, { name: 'New name' })
  client.respond('workbenchesV2.save', { ...space, name: 'New name' })
  await save
  expect(state().spaces.map(row => [row.id, row.name])).toEqual([[space.id, 'New name'], ['other', space.name]])
})

it('does not overwrite a newer space row on a delayed save reply', async () => {
  seedSpace()
  const client = wire()
  const save = saveWorkbench(space.id, { name: 'Writer one' })
  useCore.setState({ spaces: [{ ...space, name: 'Writer two', updatedAt: 3 }] })
  client.respond('workbenchesV2.save', { ...space, name: 'Writer one', updatedAt: 2 })
  await save
  expect(state().spaces[0]?.name).toBe('Writer two')
})

it('does not save an invalid blank space name', async () => {
  seedSpace()
  const client = wire()
  expect(await saveWorkbench(space.id, { name: '' })).toBeNull()
  expect(client.sent).toEqual([])
  expect(state().spaces).toEqual([space])
})

it('keeps local data on a rejected node change', async () => {
  seedSpace()
  const client = wire()
  const pending = saveWorkbench(space.id, { defaultNodeId: 'private' })
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: client.sent[0]?.id, error: { code: -32000, message: 'node-space-forbidden', data: { reason: 'node-space-forbidden' } } }))
  expect(await pending).toBeNull()
  expect(state().spaces).toEqual([space])
})

it('keeps the Line catalog when refreshing nodes', async () => {
  seedSpace()
  const client = wire()
  const pending = refreshSpace()
  reply(client)
  await pending
  expect(state().conversations).toEqual({ [chat.id]: chat })
})

it('applies overlapping space saves to the latest acknowledged workbench', async () => {
  seedSpace()
  const client = wire()
  const nodeChange = saveWorkbench(space.id, { defaultNodeId: node.id })
  const fieldChange = saveWorkbench(space.id, { name: 'Release desk' })
  expect(client.sent.filter(row => row.method === 'workbenchesV2.save')).toHaveLength(1)
  const updated = { ...space, defaultNodeId: node.id, updatedAt: 2 }
  client.respond('workbenchesV2.save', updated)
  await nodeChange
  const second = client.sent.filter(row => row.method === 'workbenchesV2.save').at(1)
  expect(second?.params).toMatchObject({ id: space.id, defaultNodeId: node.id, name: 'Release desk', stages: space.stages })
  client.respond('workbenchesV2.save', { ...updated, name: 'Release desk', updatedAt: 3 })
  await fieldChange
  expect(useCore.getState().spaces[0]).toMatchObject({ defaultNodeId: node.id, name: 'Release desk' })
})

it('restores the saved work for the destination space rather than the previous one', async () => {
  seedSpace()
  const otherChat = { ...chat, id: id(73), spaceId: 'other' }
  useCore.setState({ spaces: [space, { ...space, id: 'other' }], conversations: { [chat.id]: chat, [otherChat.id]: otherChat } })
  usePreferences.setState({ workspaceTabs: {
    [space.id]: { page: 'conversations', tabs: [{ kind: 'conversation', id: chat.id }], active: `conversation:${chat.id}` },
    other: { page: 'conversations', tabs: [{ kind: 'conversation', id: otherChat.id }], active: `conversation:${otherChat.id}` }
  } })
  const client = wire()
  switchSpace('other')
  expect(client.sent[0]?.params).toEqual({ spaceId: 'other' })
  reply(client, [])
  await expect.poll(() => state().selectedConversationId).toBe(otherChat.id)
})
