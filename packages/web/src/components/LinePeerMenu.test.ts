import { expect, it } from 'vitest'
import type { Conversation } from '@conclave/protocol'
import { chat, id, render, seedSpace, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { ConversationView } from './ConversationView'
import { LinePeerMenu, peerTargetKey, togglePeerTarget } from './LinePeerMenu'

const local = { nodeId: 'local', agent: 'claude' } as const
const remote = { nodeId: 'remote-core', agent: 'claude' } as const
const remoteCodex = { nodeId: 'remote-core', agent: 'codex' } as const

it('defaults to active for an ordinary Line and inactive for bridge and peer entries', () => {
  const trigger = (patch: Partial<Conversation>) => render(LinePeerMenu, { conversation: { ...chat, ...patch }, disabled: false })
  expect(trigger({})).toContain('data-peer-active="true"')
  expect(trigger({ lineEntry: true })).toContain('data-peer-active="false"')
  expect(trigger({ origin: { source: 'conclave://line', externalId: id(20) } })).toContain('data-peer-active="false"')
  expect(trigger({ peerCliEnabled: false })).toContain('data-peer-active="false"')
  expect(trigger({ lineEntry: true, peerCliEnabled: true })).toContain('data-peer-active="true"')
})

it('shows the custom target count only while enabled', () => {
  const conversation = { ...chat, peerCliTargets: [local, remote] }
  expect(render(LinePeerMenu, { conversation, disabled: false })).toContain('<span class="line-peer-count">2</span>')
  expect(render(LinePeerMenu, { conversation: { ...conversation, peerCliEnabled: false }, disabled: false })).not.toContain('line-peer-count')
})

it('toggles each node-agent pair independently, de-duplicating a custom list', () => {
  const all = [local, remote, remoteCodex]
  expect(peerTargetKey(remote)).toBe('remote-core:claude')
  expect(togglePeerTarget(null, all, remote)).toEqual([local, remoteCodex])
  expect(togglePeerTarget(undefined, all, local)).toEqual([remote, remoteCodex])
  expect(togglePeerTarget([local, remote, remote, remoteCodex], all, remote)).toEqual([local, remoteCodex])
  expect(togglePeerTarget([local, local, remoteCodex], all, remote)).toEqual([local, remoteCodex, remote])
  expect(togglePeerTarget([], all, remote)).toEqual([remote])
})

function showOrigin(origin: NonNullable<Conversation['origin']>, caller?: Conversation) {
  seedSpace()
  wire(['line-bridge'])
  useCore.setState({ conversations: { [chat.id]: { ...chat, origin }, ...(caller ? { [caller.id]: caller } : {}) } })
  return render(ConversationView, { id: chat.id })
}

it('renders the caller Line button with its live title or provenance fallback', () => {
  const caller = { ...chat, id: id(20), title: 'Caller Line' }
  const origin = { source: 'conclave://line', externalId: caller.id, label: 'Original caller title' }
  expect(showOrigin(origin, caller)).toContain('<button type="button" class="link-button line-origin-link">← From Caller Line</button>')
  expect(showOrigin(origin)).toContain('← From Original caller title</button>')
  expect(showOrigin({ source: origin.source, externalId: 'abcdef12-3456' })).toContain('← From abcdef12</button>')
  setLocale('zh-CN')
  expect(showOrigin(origin, caller)).toContain('← 来自 Caller Line</button>')
})

it('links safe external origins but leaves javascript and invalid URLs as text', () => {
  const origin = { source: 'bridge://github', externalId: 'issue:42', label: 'Issue #42' }
  for (const url of ['https://example.com/42', 'http://example.com/42']) {
    expect(showOrigin({ ...origin, url })).toContain(`<span class="muted line-origin-badge" title="Issue #42"><a href="${url}" target="_blank" rel="noreferrer">Issue #42</a></span>`)
  }
  for (const url of ['javascript:void(0)', '/issues/42']) {
    expect(showOrigin({ ...origin, url })).toContain('<span class="muted line-origin-badge" title="Issue #42"><span>Issue #42</span></span>')
  }
})
