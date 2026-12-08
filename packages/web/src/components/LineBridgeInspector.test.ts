import { expect, it } from 'vitest'
import { chat, render, seedSpace, wire } from '../../test/workbench-fixture'
import { selectConversation, setConversationPeerCli, useCore } from '../core-store'
import { ConversationInspector } from './ConversationInspector'
import { LineEntryDetails, LineExitResult, LineIndexPreview, approximateLineTokens, runLineExit } from './LineBridgeInspector'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { useHandoffs } from '../chat-handoff'
import { beginHandoff } from './ConversationActions'

it('adds both tabs only on a Line bridge Core', () => {
  const props = { conversation: chat, widthRatio: 0.5, onWidthRatioChange() {} }
  const { rpc } = wire()
  expect(render(ConversationInspector, props)).not.toContain('line.md')
  useCore.setState({ rpc: { ...rpc, features: ['line-bridge'] } })
  const html = render(ConversationInspector, props)
  expect(html).toContain('>line.md</button>')
  expect(html).toContain('>Entry/Exit</button>')
})

it('shows the index path, count, token estimate, and inert Markdown source', () => {
  const content = '# Line\n<script>不应运行</script>'
  const html = render(LineIndexPreview, { index: { slug: 'sample', indexPath: '/repo/.conclave/lines/sample.md', workCount: 2, content, worksDir: '/works', outputsDir: '/outputs' } })
  expect(html).toContain('aria-label="Copy index path"')
  expect(html).toContain('/repo/.conclave/lines/sample.md')
  expect(html).toContain(`2 Work records · ≈ ${approximateLineTokens(content)} tokens`)
  expect(html).toContain('&lt;script&gt;')
  expect(approximateLineTokens('abcd入口')).toBe(3)
})

it('links only web origins and displays command and HTTP results as text', () => {
  const origin = { source: 'bridge://example/issue', externalId: 'issue:42', url: 'https://example.com/42' }
  const html = render(LineEntryDetails, { origin })
  expect(html).toContain('href="https://example.com/42"')
  expect(html).toContain('issue:42')
  expect(render(LineEntryDetails, { origin: { ...origin, url: 'javascript:void(0)' } })).not.toContain('href=')
  expect(render(LineExitResult, { result: { actionId: 'post', ok: true, status: 201, url: origin.url } })).toContain('HTTP 201')
  const failed = render(LineExitResult, { result: { actionId: 'report', ok: false, error: 'not configured', output: '<b>log</b>' } })
  expect(failed).toContain('not configured')
  expect(failed).toContain('&lt;b&gt;log&lt;/b&gt;')
})

it('invokes only the requested exit with the selected Line ID', async () => {
  const { rpc, sent, respond } = wire()
  const result = runLineExit(rpc, chat.id, 'post')
  expect(sent).toMatchObject([{ method: 'lines.runExit', params: { id: chat.id, actionId: 'post' } }])
  respond('lines.runExit', { actionId: 'post', ok: true, status: 201 })
  expect(await result).toEqual({ actionId: 'post', ok: true, status: 201 })
})

it('saves peer CLI via RPC but stages Review locally without sending', async () => {
  seedSpace()
  const { sent, respond } = wire()
  selectConversation(chat.id)
  const updating = setConversationPeerCli(chat.id, true)
  expect(sent).toMatchObject([{ method: 'conversations.setPeerCli', params: { id: chat.id, enabled: true } }])
  respond('conversations.setPeerCli', { ...chat, peerCliEnabled: true })
  await updating
  expect(useCore.getState().conversations[chat.id]?.peerCliEnabled).toBe(true)
  beginHandoff(chat, 'codex', 'Review the latest Work')
  beginHandoff(chat, undefined, 'Review the latest Work')
  expect(useHandoffs.getState()[chat.id]?.agent).toBe('codex')
  expect(composerDraft(chat.id).text).toBe('Review the latest Work')
  expect(sent).toHaveLength(1)
  saveComposerDraft(chat.id, EMPTY_DRAFT)
})

it('saves a readonly peer target list, preserves it on disable, and resets it with null', async () => {
  seedSpace()
  const { sent, respond } = wire()
  const targets = [{ nodeId: 'local', agent: 'claude' }, { nodeId: 'remote-core', agent: 'codex' }] as const
  const configuring = setConversationPeerCli(chat.id, true, targets)
  expect(sent.at(-1)).toMatchObject({ method: 'conversations.setPeerCli', params: { id: chat.id, enabled: true, targets } })
  respond('conversations.setPeerCli', { ...chat, peerCliEnabled: true })
  expect(await configuring).toBe(true)
  expect(useCore.getState().conversations[chat.id]).toMatchObject({ peerCliEnabled: true, peerCliTargets: targets })

  const disabling = setConversationPeerCli(chat.id, false)
  expect(sent.at(-1)?.params).toEqual({ id: chat.id, enabled: false })
  respond('conversations.setPeerCli', { ...chat, peerCliEnabled: false })
  expect(await disabling).toBe(true)
  expect(useCore.getState().conversations[chat.id]).toMatchObject({ peerCliEnabled: false, peerCliTargets: targets })

  const resetting = setConversationPeerCli(chat.id, true, null)
  expect(sent.at(-1)?.params).toEqual({ id: chat.id, enabled: true, targets: null })
  respond('conversations.setPeerCli', { ...chat, peerCliEnabled: true, peerCliTargets: null })
  expect(await resetting).toBe(true)
  expect(useCore.getState().conversations[chat.id]).toMatchObject({ peerCliEnabled: true, peerCliTargets: null })

  const refreshing = setConversationPeerCli(chat.id, true)
  respond('conversations.setPeerCli', { ...chat, peerCliEnabled: true, peerCliTargets: [targets[1]] })
  expect(await refreshing).toBe(true)
  expect(useCore.getState().conversations[chat.id]).toMatchObject({ peerCliTargets: [targets[1]] })
})

it('shows caller label and node and renders the caller Line ID as a button', () => {
  const origin = { source: 'conclave://line', externalId: chat.id, label: 'Launch review', nodeId: 'remote-core' }
  const html = render(LineEntryDetails, { origin })
  expect(html).toContain('<dt>Origin label</dt><dd>Launch review</dd>')
  expect(html).toContain('<dt>Origin node</dt><dd>remote-core</dd>')
  expect(html).toContain(`<button type="button" class="link-button">${chat.id}</button>`)
})
