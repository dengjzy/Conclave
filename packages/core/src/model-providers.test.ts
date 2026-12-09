import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, RPC_ERROR } from '@conclave/protocol'
import { retiredError, retiredWireFixture } from '../test/retired-wire-fixture'
import { retiredProviderId, retiredProviderInput, retiredProviderReason } from '../test/historical-provider-rows'

describe('retired provider RPCs', () => {
  const core = retiredWireFixture()
  const error = retiredError(retiredProviderReason)

  it('omits the capability in system.hello without changing v19', async () => {
    const hello = await core.live('system.hello', { protocolVersion: PROTOCOL_VERSION })
    expect(hello.features).not.toContain('model-providers')
    expect(hello.protocolVersion).toBe(PROTOCOL_VERSION)
  })

  it('retires list on the local Core', async () => {
    expect(await core.call('modelProviders.list', {}, 'conversations')).toEqual(error)
  })

  it('does not forward list to an older peer', async () => {
    expect(await core.call('modelProviders.list', { nodeId: 'peer', spaceId: 'default' }, 'nodes')).toEqual(error)
  })

  it('rejects a well-formed custom save', async () => {
    expect(await core.call('modelProviders.save', retiredProviderInput, 'conversations', 'conversation_stages')).toEqual(error)
  })

  it('rejects a save that would have kept an existing key', async () => {
    expect(await core.call('modelProviders.save', { ...retiredProviderInput, id: retiredProviderId, apiKey: null })).toEqual(error)
  })

  it('retires remove without looking up the historical id', async () => {
    expect(await core.call('modelProviders.remove', { id: retiredProviderId })).toEqual(error)
  })

  it('retires probe without an endpoint request', async () => {
    expect(await core.call('modelProviders.probe', { id: retiredProviderId, nodeId: 'peer' })).toEqual(error)
  })

  it.each([
    ['modelProviders.list', { nodeId: 1 }],
    ['modelProviders.save', { name: 'incomplete' }],
    ['modelProviders.save', { ...retiredProviderInput, preset: 'unknown' }],
    ['modelProviders.save', { ...retiredProviderInput, models: [] }],
    ['modelProviders.save', { ...retiredProviderInput, anthropic: { baseUrl: 'http://remote.example', auth: 'api_key', env: {} } }],
    ['modelProviders.remove', { id: 'bad id' }],
    ['modelProviders.probe', {}]
  ] as const)('validates %s params before rejecting', async (method, params) => {
    expect(await core.raw(method, params)).toMatchObject({ error: { code: RPC_ERROR.invalidParams, data: { reason: 'invalid-params' } } })
  })

  it('does not populate the inspection catalog on a current Core', async () => {
    expect((await core.live('nodes.inspect', { id: 'local' })).core?.modelProviders).toBeUndefined()
  })
})
