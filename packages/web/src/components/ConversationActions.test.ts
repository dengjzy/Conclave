import type { StateCreator } from 'zustand'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type Conversation, type ConversationConfiguration, type RpcConnection } from '@conclave/protocol'
import { useCore } from '../core-store'
import { useConfirmDialog } from '../confirm-dialog'
import { setLocale } from '../i18n'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { useInitialMessages } from '../initial-messages'
import { useChat } from '../chat-state'
import { buildTurnStops, ChatTurnRail } from './ChatTurnRail'
import { conversationSessionId, deleteConversation, newConversationFrom, sendToNewConversation } from './ConversationActions'
import { ConversationDraft } from './ConversationDraft'
import { ConversationView } from './ConversationView'

vi.hoisted(() => {
  vi.stubGlobal('window', { conclave: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const source: Conversation = {
  id: '11111111-1111-4111-8111-111111111111', title: 'Original', titleLocked: false, agent: 'claude',
  workspacePath: '/worktree/app', projectPaths: ['/worktree/app', '/worktree/lib'], managedWorkspace: false,
  sessionId: 'running-session', createdAt: 1, updatedAt: 1, chat: { turn: 'running' },
  chatOptions: { permissionMode: 'acceptEdits', model: 'old', effort: 'low' }
}
const configuration: ConversationConfiguration = { agent: 'codex', projectPaths: ['/worktree/app', '/worktree/lib'], permissionMode: 'plan', model: 'gpt-6', effort: 'high' }

function connect(features = ['conversation-configuration', 'chat-options']) {
  const sent: Array<{ id: number; method: string; params: unknown }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features, close() {}, closed: new Promise(() => {}) }
  useCore.setState({ rpc, conversations: { [source.id]: source }, section: 'conversations', selectedConversationId: source.id })
  return { rpc, sent }
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  useChat.setState({}, true)
})
afterEach(() => {
  useConfirmDialog.getState().current?.answer(false)
  setLocale('zh-CN')
  useInitialMessages.setState({}, true)
  saveComposerDraft(source.id, EMPTY_DRAFT)
  saveComposerDraft(null, EMPTY_DRAFT)
  const from = useCore.getState().conversationDraftFrom
  if (from) saveComposerDraft(from.key, EMPTY_DRAFT)
})

describe('new conversation from current settings', () => {
  it('opens a blank draft from the core snapshot without creating a conversation or touching other drafts', async () => {
    const { rpc, sent } = connect()
    saveComposerDraft(null, { text: 'ordinary draft', mentions: [], images: [] })
    saveComposerDraft(source.id, { text: 'source input', mentions: [], images: [{ id: `${'a'.repeat(64)}.png`, width: 16, height: 16 }] })
    const opening = newConversationFrom(source)
    expect(sent).toMatchObject([{ method: 'conversations.configuration', params: { id: source.id } }])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: configuration }))
    await opening
    const state = useCore.getState()
    expect(state).toMatchObject({ conversationDraft: true, selectedConversationId: null,  conversationDraftProjects: { paths: configuration.projectPaths }, conversationDraftFrom: { title: source.title, configuration } })
    expect(state.conversations).toEqual({ [source.id]: source })
    expect(composerDraft(null).text).toBe('ordinary draft')
    expect(composerDraft(source.id).images).toHaveLength(1)
    expect(composerDraft(state.conversationDraftFrom!.key)).toEqual(EMPTY_DRAFT)
    expect(sent).toHaveLength(1)
    const html = renderToStaticMarkup(createElement(ConversationDraft))
    expect(html).toContain('aria-label="权限模式：规划"')
    expect(html).toContain('Original')
    expect(html).toContain('开始新的会话')
    expect(html).not.toContain('ordinary draft')
    expect(html).not.toContain('source input')
  })

  it('stores a legacy Core’s native Auto under its current name in a reused draft', async () => {
    const { rpc, sent } = connect()
    const opening = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, agent: 'antigravity', permissionMode: 'bypass' } }))
    await opening
    expect(useCore.getState().conversationDraftFrom?.configuration.permissionMode).toBe('auto')
    setLocale('en')
    expect(renderToStaticMarkup(createElement(ConversationDraft))).toContain('Permission mode：Auto')
  })

  it('preserves the current page on failure and starts afresh on every successful request', async () => {
    const { rpc, sent } = connect()
    const failed = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'source is gone' } }))
    await failed
    expect(useCore.getState()).toMatchObject({ selectedConversationId: source.id, conversationDraft: false })
    const first = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: configuration }))
    await first
    const previous = useCore.getState().conversationDraftFrom!
    saveComposerDraft(previous.key, { text: 'unsent', mentions: [], images: [] })
    const second = newConversationFrom(source)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: configuration }))
    await second
    expect(useCore.getState().conversationDraftFrom?.key).not.toBe(previous.key)
    expect(composerDraft(previous.key)).toEqual(EMPTY_DRAFT)
  })

  it('offers the header action only for ordinary conversations on a supporting core', () => {
    connect()
    const render = () => renderToStaticMarkup(createElement(ConversationView, { id: source.id }))
    expect(render()).toContain('aria-label="同配置新建"')
    connect([])
    expect(render()).not.toContain('aria-label="同配置新建"')
    connect()
    for (const patch of [{ taskId: 'task' }, { discussionId: 'group' }, { routineId: 'routine' }, { squadRunId: 'squad' }, { helperOf: 'parent' }]) {
      useCore.setState({ conversations: { [source.id]: { ...source, ...patch } } })
      expect(render()).not.toContain('aria-label="同配置新建"')
    }
  })
})

describe('send to a new conversation', () => {
  const image = { id: `${'b'.repeat(64)}.png`, width: 16, height: 16 }
  const created: Conversation = { ...source, id: '22222222-2222-4222-8222-222222222222', agent: 'codex', sessionId: null, chat: undefined }

  it('creates it on the core snapshot and opens it on the message, leaving the source alone', async () => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', 'deferred-conversation-start'])
    const reply = (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result }))
    const sending = sendToNewConversation(source, 'next task', [image])
    expect(sent).toMatchObject([{ method: 'conversations.configuration', params: { id: source.id } }])
    reply(0, configuration)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ method: 'conversations.create', params: {
      agent: 'codex', projectPaths: configuration.projectPaths, deferStart: true, allowBypass: true, permissionMode: 'plan', model: 'gpt-6', effort: 'high'
    } })
    reply(1, created)
    expect(await sending).toBe(true)
    expect(useCore.getState().selectedConversationId).toBe(created.id)
    expect(useInitialMessages.getState()[created.id]).toMatchObject({ text: 'next task', images: [image] })
    await vi.waitFor(() => expect(sent[2]).toMatchObject({ method: 'conversations.continue', params: { id: created.id } }))
    expect(JSON.stringify(sent.slice(1))).not.toContain(source.id)
    reply(2, { ...created, sessionId: 'new-session' })
    await vi.waitFor(() => expect(sent[3]?.method).toBe('conversations.send'))
    reply(3, { ok: true })
    await vi.waitFor(() => expect(useInitialMessages.getState()[created.id]).toBeUndefined())
  })

  it.each([
    { features: [], marker: false },
    { features: ['antigravity-client-bypass'], marker: true }
  ])('reuses the source Core’s meaning of bypass when sending to a new Line ($features)', async ({ features, marker }) => {
    const { rpc, sent } = connect(['conversation-configuration', 'chat-options', ...features])
    const sending = sendToNewConversation(source, 'next', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ...configuration, agent: 'antigravity', permissionMode: 'bypass' } }))
    await vi.waitFor(() => expect(sent[1]?.params).toMatchObject({ permissionMode: 'bypass', clientBypass: marker }))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[1]?.id, result: created }))
    await vi.waitFor(() => expect(sent[2]?.method).toBe('conversations.send'))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[2]?.id, result: { ok: true } }))
    expect(await sending).toBe(true)
  })

  it('opens immediately and submits for durable acceptance without waiting for agent startup', async () => {
    const { rpc, sent } = connect(['conversation-configuration', 'deferred-conversation-start', 'durable-initial-message'])
    const reply = (index: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[index]?.id, result }))
    const sending = sendToNewConversation(source, 'next task', [image])
    reply(0, configuration)
    await vi.waitFor(() => expect(sent[1]?.method).toBe('conversations.create'))
    expect(sent[1]).toMatchObject({ params: { deferStart: true } })
    reply(1, created)
    expect(await sending).toBe(true)
    expect(useCore.getState().selectedConversationId).toBe(created.id)
    expect(sent[2]).toMatchObject({ method: 'conversations.submit', params: { id: created.id, text: 'next task', images: [image.id] } })
    const initialMessage = useInitialMessages.getState()[created.id]!
    reply(2, { ...created, initialMessage: { ...initialMessage, phase: 'accepted' } })
    await vi.waitFor(() => expect(useInitialMessages.getState()[created.id]).toBeUndefined())
    expect(useCore.getState().conversations[created.id]?.initialMessage?.phase).toBe('accepted')
    expect(sent).toHaveLength(3)
  })

  it('sends nothing for a conversation whose settings cannot be reused, and stays put when core refuses', async () => {
    const { rpc, sent } = connect()
    expect(await sendToNewConversation({ ...source, taskId: 'task' }, 'next task', [])).toBe(false)
    expect(sent).toHaveLength(0)
    const sending = sendToNewConversation(source, 'next task', [])
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, error: { code: -32000, message: 'source is gone' } }))
    expect(await sending).toBe(false)
    expect(sent).toHaveLength(1)
    expect(useCore.getState().selectedConversationId).toBe(source.id)
  })

})

describe('initial message status in a reopened conversation', () => {
  const initialMessage = { ref: '33333333-3333-4333-8333-333333333333', text: 'durable first message', images: [], at: 1000, error: null }
  const show = (phase: NonNullable<Conversation['initialMessage']>['phase'], logged = false) => {
    connect(['durable-initial-message'])
    const conversation: Conversation = { ...source, sessionId: null, chat: null, initialMessage: { ...initialMessage, phase, error: phase === 'uncertain' ? 'connection lost' : null } }
    useCore.setState({ conversations: { [source.id]: conversation } })
    useChat.setState({ [source.id]: { items: logged ? [{ ...initialMessage, kind: 'user', id: `u:${initialMessage.ref}`, stageId: 'stage', revision: 0 }] : [], before: null } })
    saveComposerDraft(source.id, { ...EMPTY_DRAFT, text: 'follow-up message' })
    return renderToStaticMarkup(createElement(ConversationView, { id: source.id }))
  }

  it('shows persisted accepted and failed messages without any local copy', () => {
    const accepted = show('accepted')
    expect(accepted).toContain('durable first message')
    expect(accepted).toContain('首条消息已接收')
    expect(accepted.match(/<button[^>]*aria-label="发送[^>]*>/)?.[0]).toContain('disabled=""')
    const failed = show('failed')
    expect(failed).toContain('首条消息未发送')
    expect(failed).toContain('>重试</button>')
  })

  it('keeps an uncertain warning beside an out-log message, with no retry and a usable composer', () => {
    const html = show('uncertain', true)
    expect(html.match(/durable first message/g)).toHaveLength(1)
    expect(html).toContain('首条消息的投递状态无法确认')
    expect(html).toContain('connection lost')
    expect(html).not.toContain('>重试</button>')
    const send = html.match(/<button[^>]*aria-label="发送[^>]*>/)?.[0]
    expect(send).toBeDefined()
    expect(send).not.toContain('disabled=""')
  })

  it('offers a safe retry when the submit receipt was lost before core status arrived', () => {
    connect(['durable-initial-message'])
    useInitialMessages.setState({ [source.id]: { ...initialMessage, phase: 'failed', durable: true, error: 'connection closed' } })
    const html = renderToStaticMarkup(createElement(ConversationView, { id: source.id }))
    expect(html).toContain('首条消息是否已接收尚未确认')
    expect(html).toContain('>重试</button>')
    expect(html).not.toContain('首条消息未发送')
  })

  it('hides the optimistic copy after a sent receipt', () => {
    useInitialMessages.setState({ [source.id]: { ...initialMessage, phase: 'sending', durable: true } })
    const html = show('sent', true)
    expect(html.match(/durable first message/g)).toHaveLength(1)
    expect(html).not.toContain('正在发送首条消息')
    expect(html).not.toContain('chat-initial-error')
  })
})

describe('conversation navigation', () => {
  const now = 1
  it('prefers underlying CLI providerSessionId for copying session ID and renders multi-turn rail stops', () => {
    expect(
      conversationSessionId({
        id: '11111111-1111-4111-8111-111111111111',
        providerSessionId: 'dfd164ec-2ebf-4623-8400-51e4627faaad'
      })
    ).toEqual({
      full: 'dfd164ec-2ebf-4623-8400-51e4627faaad',
      short: 'dfd164ec…'
    })
    expect(conversationSessionId({ id: '11111111-1111-4111-8111-111111111111' })).toEqual({
      full: '11111111-1111-4111-8111-111111111111',
      short: '11111111…'
    })

    const container = { current: null }
    const single = buildTurnStops([{ key: 'u1', prompt: 'Hello', reply: 'Hi', at: now }])
    expect(renderToStaticMarkup(createElement(ChatTurnRail, { turns: single, container, onJump: () => {} }))).toBe('')

    const turns = buildTurnStops([
      { key: 'u1', prompt: 'Inspect architecture', reply: 'Here is the overview', at: now },
      { key: 'u2', prompt: 'Update agenda channels', reply: 'Built-in GitHub, GitLab, and Jira are active', at: now }
    ])
    const railHtml = renderToStaticMarkup(createElement(ChatTurnRail, { turns, container, onJump: () => {} }))
    expect(railHtml).toContain('aria-label="对话轮次导航"')
    expect(railHtml).toContain('第 1 / 2 轮：Inspect architecture')
    expect(railHtml).toContain('第 2 / 2 轮：Update agenda channels')
  })
})

describe('delete confirmation', () => {
  it.each([
    { locale: 'en', cleanup: true, copy: 'This deletes this Line, its 2 child lines, and their agent session records. Project files will not be deleted.' },
    { locale: 'en', cleanup: false, copy: 'This deletes this Line and its 2 child lines. Project files will not be deleted.' },
    { locale: 'zh-CN', cleanup: true, copy: '将同时删除此工作线及其 2 条子线，并清理对应的 Agent 会话记录。项目里的代码和文件不会被删除。' },
    { locale: 'zh-CN', cleanup: false, copy: '将同时删除此工作线及其 2 条子线。项目里的代码和文件不会被删除。' }
  ] as const)('shows the child count with cleanup=$cleanup in $locale', async ({ locale, cleanup, copy }) => {
    setLocale(locale)
    const { sent } = connect(cleanup ? ['conversation-session-cleanup'] : [])
    const child = { ...source, id: '22222222-2222-4222-8222-222222222222', origin: { source: 'conclave://line', externalId: source.id } }
    const grandchild = { ...child, id: '33333333-3333-4333-8333-333333333333', origin: { ...child.origin, externalId: child.id } }
    const outside = { ...child, id: '44444444-4444-4444-8444-444444444444', spaceId: 'outside' }
    useCore.setState({ conversations: Object.fromEntries([source, child, grandchild, outside].map(line => [line.id, line])) })
    const deleting = deleteConversation(source)
    const confirmation = useConfirmDialog.getState().current
    expect(confirmation).toMatchObject({ message: copy, danger: true })
    confirmation?.answer(false)
    expect(await deleting).toBe(false)
    expect(sent).toEqual([])
  })

  it.each([
    { cleanup: true, copy: 'Delete this conversation, its delegated conversations, and their external agent history? Project files and working directories will be kept.' },
    { cleanup: false, copy: 'Delete this conversation and its chat history? Project and Conclave-managed directories and their files will be kept.' }
  ])('keeps the normal confirmation when there are no children (cleanup=$cleanup)', async ({ cleanup, copy }) => {
    setLocale('en')
    const { rpc, sent } = connect(cleanup ? ['conversation-session-cleanup'] : [])
    const deleting = deleteConversation(source)
    const confirmation = useConfirmDialog.getState().current
    expect(confirmation).toMatchObject({ message: copy, danger: true })
    confirmation?.answer(true)
    await vi.waitFor(() => expect(sent).toMatchObject([{ method: 'conversations.delete', params: { id: source.id } }]))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: { ok: true } }))
    expect(await deleting).toBe(true)
  })
})
