import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { historicalStageRoute, markHistoricallyRouted, retiredProviderId, retiredProviderReason } from '../test/historical-provider-rows'
import { retiredWireFixture } from '../test/retired-wire-fixture'

describe('historical conversation routing', () => {
  const core = retiredWireFixture()

  async function history(route: string) {
    const source = await core.live('conversations.create', { agent: 'codex', projectPaths: [], deferStart: true })
    markHistoricallyRouted(core.db, source.id)
    const stageId = randomUUID()
    core.db.prepare(`INSERT INTO conversation_stages (id, conversation_id, agent, provider_session_id, received_sequence, started_at, ended_at, provider_route)
      VALUES (?, ?, 'codex', 'historical-session', 0, 1, 2, ?)`).run(stageId, source.id, route)
    return { id: source.id, stageId }
  }

  it('lists the historical selection and stage snapshot over v19', async () => {
    const { id, stageId } = await history(JSON.stringify(historicalStageRoute))
    expect((await core.live('conversations.list', {})).find(line => line.id === id)?.modelProvider).toBe(retiredProviderId)
    expect(await core.live('conversations.stages', { id })).toMatchObject([{ id: stageId, route: historicalStageRoute }])
  })

  it('reads a damaged stage as unknown history and still rejects continuation', async () => {
    const { id, stageId } = await history('{')
    expect(await core.live('conversations.stages', { id })).toMatchObject([{ id: stageId, route: { providerId: 'unreadable' } }])
    expect(await core.call('conversations.continue', { id }, 'conversations', 'conversation_stages')).toMatchObject({ error: { data: { reason: retiredProviderReason } } })
  })

  it('hands off to a new native conversation while preserving the source and stages', async () => {
    const { id, stageId } = await history(JSON.stringify(historicalStageRoute))
    const handoff = await core.live('conversations.handoff', { id, agent: 'claude', note: 'Keep the original for reference', stopRunning: false })
    expect(handoff.id).not.toBe(id)
    expect(handoff.modelProvider).toBeNull()
    await expect.poll(async () => (await core.live('conversations.get', { id: handoff.id })).initialMessage?.phase).toBe('sent')
    expect(await core.live('conversations.get', { id })).toMatchObject({ modelProvider: retiredProviderId, sessionId: null })
    expect(await core.live('conversations.stages', { id })).toMatchObject([{ id: stageId, route: historicalStageRoute }])
    expect(await core.live('conversations.stages', { id: handoff.id })).toMatchObject([{ agent: 'claude', route: null }])
  })

  it('accepts an explicit null same-agent handoff from an older v19 client', async () => {
    const source = await core.live('conversations.create', { agent: 'claude', projectPaths: [], deferStart: true })
    markHistoricallyRouted(core.db, source.id)
    const handoff = await core.live('conversations.handoff', { id: source.id, agent: 'claude', modelProvider: null, note: 'Switch to my native account', stopRunning: false })
    expect(handoff.id).not.toBe(source.id)
    expect(handoff.modelProvider).toBeNull()
    await expect.poll(async () => (await core.live('conversations.get', { id: handoff.id })).initialMessage?.phase).toBe('sent')
    expect((await core.live('conversations.get', { id: source.id })).modelProvider).toBe(retiredProviderId)
  })
})
