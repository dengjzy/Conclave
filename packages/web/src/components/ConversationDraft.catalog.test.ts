import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Node } from '@conclave/protocol'
import { beginRender, control, dispatch, mountEffect } from '../../test/workbench-events'
import { render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { loadCachedAgentCatalog, saveCachedAgentCatalog } from '../agent-catalog-cache'
import { saveCachedNodeAgents } from '../agent-detection-cache'
import { agentCatalogStateKey, openConversationDraft, useCore } from '../core-store'
import { saveComposerDraft } from '../composer-drafts'
import { readNodeInspection } from '../workspace-nodes'
import { ConversationDraft } from './ConversationDraft'

const nodeId = 'dell'
const agent = 'antigravity'
const method = 'conversations.chatCatalog'
const catalog = (label: string) => ({ models: [{ id: label, label, description: null, efforts: [], isDefault: true }] })
const scope = () => agentCatalogStateKey(useCore.getState(), nodeId, agent)
const draft = () => { beginRender({ fresh: true }); return render(ConversationDraft, {}) }
const mountCatalog = () => mountEffect(deps => deps.includes(scope()))

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value)
  })
  seedSpace()
  const node = Node.parse({ id: nodeId, label: 'Dell', transport: { kind: 'core', url: 'http://127.0.0.1:2314' }, status: 'online', supportsAgentHost: true })
  useCore.setState({ nodes: [node] })
  saveCachedNodeAgents(nodeId, [agent])
  openConversationDraft(['/repo'], null, nodeId, agent)
  saveComposerDraft(useCore.getState().conversationDraftKey, { text: 'Hello', images: [], mentions: [] })
})
afterEach(() => vi.unstubAllGlobals())

it('renders the remote cached picker before effects run and keeps it on a null RPC result', async () => {
  saveCachedAgentCatalog('local', agent, catalog('Local only'))
  saveCachedAgentCatalog(nodeId, agent, catalog('Dell cached'))
  const { sent, respond } = wire(['chat-options', 'core-node-federation'])
  const initial = draft()
  expect(sent).toEqual([])
  expect(initial).toContain('Dell cached')
  expect(initial).not.toMatch(/Local only|Loading models|Default model · Retry/)
  mountCatalog()
  expect(sent).toMatchObject([{ method, params: { agent, nodeId, spaceId: space.id } }])
  respond(method, null)
  await expect.poll(() => useCore.getState().agentCatalogStates[scope()]).toBe('unavailable')
  expect(draft()).toContain('Dell cached')
  expect(loadCachedAgentCatalog(nodeId, agent)).toEqual(catalog('Dell cached'))
})

it('shows loading, offers a forced retry on failure, then displays the recovered model', async () => {
  const { sent, respond } = wire(['chat-options', 'core-node-federation'])
  expect(draft()).toContain('Loading models…')
  mountCatalog()
  respond(method, null)
  await expect.poll(() => useCore.getState().agentCatalogStates[scope()]).toBe('unavailable')
  expect(draft()).toContain('Default model · Retry')
  const retry = control('button', 'children', 'Default model · Retry')
  expect(retry.disabled).toBe(false)
  expect(control('button', 'className', 'chat-input-button').disabled).toBe(false)
  dispatch(retry, 'onClick')
  expect(sent.map(frame => frame.params)).toEqual([{ agent, nodeId, spaceId: space.id }, { agent, nodeId, spaceId: space.id, refresh: true }])
  expect(draft()).toContain('Loading models…')
  respond(method, catalog('Recovered model'))
  await expect.poll(() => draft()).toContain('Recovered model')
  expect(loadCachedAgentCatalog(nodeId, agent)).toEqual(catalog('Recovered model'))
})

it('fills a cold picker while a changed remote scope is still revalidating', async () => {
  const { rpc, sent, respond } = wire(['chat-options', 'core-node-federation'])
  expect(draft()).toContain('Loading models…')
  mountCatalog()
  useCore.setState({ environmentByNode: { [nodeId]: {
    checkedAt: 1, searchPath: [], checks: [{ tool: agent, status: 'ok', signedIn: true, version: '1.6', path: '/bin/agy' }]
  } } })
  draft()
  mountCatalog()
  expect(sent).toHaveLength(2)
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: catalog('First probe') }))
  await expect.poll(() => draft()).toContain('First probe')
  expect(useCore.getState().agentCatalogStates[scope()]).toBe('loading')
  respond(method, catalog('Refreshed probe'))
  await expect.poll(() => draft()).toContain('Refreshed probe')
  expect(loadCachedAgentCatalog(nodeId, agent)).toEqual(catalog('Refreshed probe'))
})

it('can send using the default model when both the cache and the probe are unavailable', async () => {
  const { sent, respond } = wire(['chat-options', 'core-node-federation'])
  useCore.setState({ conversationDraftFrom: {
    key: 'reused', title: 'Previous Line',
    configuration: { agent, projectPaths: ['/repo'], permissionMode: null, effort: 'high', model: 'retired' }
  } })
  expect(draft()).toContain('Loading models…')
  mountCatalog()
  respond(method, null)
  await expect.poll(() => draft()).toContain('Default model · Retry')
  dispatch(control('button', 'className', 'chat-input-button'), 'onClick')
  const create = sent.find(frame => frame.method === 'conversations.create')
  expect(create?.params).toMatchObject({ agent, spaceId: space.id, nodeId, permissionMode: 'bypass', clientBypass: false })
  expect(create?.params).not.toHaveProperty('model')
  expect(create?.params).not.toHaveProperty('effort')
})

it.each([
  { features: ['antigravity-client-bypass'], expected: { permissionMode: 'auto' } },
  { features: [], expected: { permissionMode: 'bypass', clientBypass: false } }
])('uses the paired Core’s advertised permission modes ($features)', async ({ features, expected }) => {
  const { rpc, sent, respond } = wire(['chat-options', 'core-node-federation', 'node-connection-test', 'antigravity-client-bypass'])
  draft()
  mountEffect(deps => deps.includes(rpc) && deps.includes(nodeId) && deps.includes('online') && deps.includes(false))
  respond('nodes.inspect', { ...useCore.getState().nodes[0], core: {
    daemon: true, pty: true, serverVersion: 'test', protocolVersion: 19, compatible: true, environment: null, features
  } })
  expect((await readNodeInspection(rpc, nodeId)).core?.features).toEqual(features)
  expect(draft()).toContain('Permission mode：Auto')
  dispatch(control('button', 'className', 'chat-input-button'), 'onClick')
  const frame = sent.find(entry => entry.method === 'conversations.create')
  expect(frame?.params).toMatchObject({ agent, nodeId, ...expected })
})
