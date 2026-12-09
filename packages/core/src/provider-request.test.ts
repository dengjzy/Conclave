import { describe, expect, it } from 'vitest'
import type { RpcMethod } from '@conclave/protocol'
import { markHistoricallyRouted, retiredProviderId, retiredProviderReason } from '../test/historical-provider-rows'
import { legacyId, retiredWireFixture } from '../test/retired-wire-fixture'

describe('historical routed conversations cannot spend native quota', () => {
  const core = retiredWireFixture()
  const rejected = { error: { message: expect.stringContaining('hand off to a native agent'), data: { reason: retiredProviderReason } } }

  async function attempt(method: RpcMethod, params: object = {}) {
    const line = await core.live('conversations.create', { agent: 'claude', projectPaths: [], deferStart: true })
    markHistoricallyRouted(core.db, line.id)
    const response = await core.raw(method, { id: line.id, ...params })
    expect(await core.live('conversations.get', { id: line.id })).toMatchObject({ sessionId: null, modelProvider: retiredProviderId })
    expect(await core.live('conversations.stages', { id: line.id })).toEqual([])
    return response
  }

  it('rejects a send before starting or writing to an agent', async () => {
    expect(await attempt('conversations.send', { text: 'continue' })).toMatchObject(rejected)
  })

  it('rejects a submit before scheduling an initial message', async () => {
    expect(await attempt('conversations.submit', { text: 'start', ref: legacyId })).toMatchObject(rejected)
    expect(core.db.prepare('SELECT initial_message FROM conversations').get()?.initial_message).toBeNull()
  })

  it('rejects a continue before resuming an agent', async () => {
    expect(await attempt('conversations.continue')).toMatchObject(rejected)
  })

  it('rejects dispatch of a queued message', async () => {
    expect(await attempt('conversations.sendQueued')).toMatchObject(rejected)
  })

  it('does not translate a historical reply with native billing', async () => {
    expect(await attempt('conversations.translate', { text: 'hello', to: 'zh-CN' })).toMatchObject(rejected)
  })

  it('does not generate a commit message with native billing', async () => {
    expect(await attempt('git.commitMessage', { kind: 'conversation', project: '/historical' })).toMatchObject(rejected)
  })
})
