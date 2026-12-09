import { describe, expect, it } from 'vitest'
import { AGENT_KINDS, agentDescriptor } from '@conclave/protocol'
import { retiredWireFixture } from '../test/retired-wire-fixture'
import { markHistoricallyRouted, retiredProviderId, retiredProviderReason } from '../test/historical-provider-rows'
import { adapterOf } from './agents'

describe('retired provider launch', () => {
  const core = retiredWireFixture()

  it.each(AGENT_KINDS)('%s no longer exposes external route support', (agent) => {
    expect(agentDescriptor(agent).capabilities).not.toHaveProperty('modelProviders')
    expect(adapterOf(agent)).not.toHaveProperty('providerModels')
  })

  it.each(['claude', 'codex', 'opencode', 'pi', 'dsh', 'zcode'] as const)('%s builds its native command without route overrides', (agent) => {
    const launch = adapterOf(agent).command({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })
    expect(launch.command).toBe(agent)
    expect(JSON.stringify(launch)).not.toMatch(/CONCLAVE_(MODEL_PROVIDER|DSH_PROVIDER)|conclave-historical-plan|ZCODE_PERSONAL_PROVIDER_CONFIG_FILE/)
  })

  it('rejects even a valid legacy selection before resolving a node', async () => {
    expect(await core.call('conversations.create', { agent: 'claude', projectPaths: [], nodeId: 'peer', modelProvider: retiredProviderId }, 'conversations')).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })

  it('starts on the native account when an older client explicitly selects null', async () => {
    const line = await core.live('conversations.create', { agent: 'claude', projectPaths: [], modelProvider: null })
    expect(line).toMatchObject({ modelProvider: null, sessionId: 'pipe-1' })
    expect(await core.live('conversations.stages', { id: line.id })).toMatchObject([{ route: null }])
  })

  it('does not offer a native catalog as if it belonged to a retired selection', async () => {
    expect(await core.call('conversations.chatCatalog', { agent: 'claude', modelProvider: retiredProviderId })).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })

  it('prevents creating a helper that would silently use a native account', async () => {
    const parent = await core.live('conversations.create', { agent: 'claude', projectPaths: [], deferStart: true })
    markHistoricallyRouted(core.db, parent.id)
    expect(await core.call('conversations.create', { agent: 'claude', projectPaths: [], helperOf: parent.id, deferStart: true }, 'conversations')).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })

  it('rejects a same-agent handoff on the historical conversation', async () => {
    const line = await core.live('conversations.create', { agent: 'claude', projectPaths: [], deferStart: true })
    markHistoricallyRouted(core.db, line.id)
    expect(await core.call('conversations.handoff', { id: line.id, agent: 'claude', note: 'continue', stopRunning: false }, 'conversations')).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })

  it('rejects legacy explicit routes even for a different agent handoff', async () => {
    const line = await core.live('conversations.create', { agent: 'claude', projectPaths: [], deferStart: true })
    expect(await core.call('conversations.handoff', { id: line.id, agent: 'codex', note: '', stopRunning: false, modelProvider: retiredProviderId }, 'conversations')).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })
})
