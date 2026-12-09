import { describe, expect, it } from 'vitest'
import { CORE_FEATURES, PROTOCOL_VERSION, rpcNotifications, rpcSchemas } from './rpc'
import { ConversationStage } from './conversation'
import { NodeCoreInspection } from './execution-node'
import { MODEL_PROVIDER_PRESET_IDS, ModelProviderInput, ProviderUrl } from './model-provider'

const model = { id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }
const endpoint = { baseUrl: 'http://127.0.0.1:4000', auth: 'api_key', env: {} }
const input = { id: null, name: 'Legacy', preset: 'custom', anthropic: endpoint, models: [model], defaultModel: model.id, smallModel: model.id, agents: ['claude'], apiKey: 'test-only' }
const { apiKey: _key, ...publicInput } = input
const provider = { ...publicInput, id: 'legacy', openai: null, hasKey: true, revision: 1, createdAt: 1, updatedAt: 2 }
const inspection = { compatible: true, environment: null, serverVersion: 'test', protocolVersion: 19, daemon: true, pty: true }

describe('retired provider v19 schema', () => {
  it.each(MODEL_PROVIDER_PRESET_IDS)('still validates the %s preset literal in old frames', (preset) => {
    expect(ModelProviderInput.parse({ ...input, preset }).preset).toBe(preset)
  })

  it('does not advertise the feature or change the wire version', () => {
    expect(CORE_FEATURES).not.toContain('model-providers')
    expect(PROTOCOL_VERSION).toBe(19)
  })

  it('validates the same scoped save params', () => {
    expect(rpcSchemas['modelProviders.save'].params.parse({ ...input, nodeId: 'peer', spaceId: 'default' })).toMatchObject({ ...input, nodeId: 'peer', spaceId: 'default' })
  })

  it('still rejects insecure or credential-bearing legacy URLs', () => {
    expect(ProviderUrl.safeParse('http://remote.example/v1').success).toBe(false)
    expect(ProviderUrl.safeParse('https://user:secret@remote.example').success).toBe(false)
    expect(ProviderUrl.safeParse('https://remote.example?token=secret').success).toBe(false)
    expect(ProviderUrl.parse(endpoint.baseUrl)).toBe(endpoint.baseUrl)
  })

  it('reads the old notification without retaining an extraneous key', () => {
    expect(rpcNotifications['modelProviders.changed'].parse({ providers: [{ ...provider, apiKey: 'ignored' }] })).toEqual({ providers: [provider] })
  })

  it('reads an old node inspection but does not require a catalog', () => {
    expect(NodeCoreInspection.parse(inspection).modelProviders).toBeUndefined()
    expect(NodeCoreInspection.parse({ ...inspection, modelProviders: [provider] }).modelProviders).toEqual([provider])
  })

  it('reads the persisted stage route on the conversation wire', () => {
    const id = '11223344-0000-4000-8000-000000000001'
    const route = { providerId: 'legacy', name: 'Legacy', wire: 'anthropic', baseUrl: endpoint.baseUrl, anthropic: endpoint, key: 'legacy-route', models: [model], defaultModel: model.id, smallModel: model.id }
    expect(ConversationStage.parse({ id, conversationId: id, agent: 'claude', providerSessionId: 'native-id', sessionId: null, receivedSequence: 0, startedAt: 1, endedAt: 2, exitCode: 0, route }).route).toEqual(route)
  })

  it('accepts historical selections in create and handoff frames before Core rejects them', () => {
    expect(rpcSchemas['conversations.create'].params.parse({ agent: 'claude', projectPaths: [], modelProvider: 'legacy' }).modelProvider).toBe('legacy')
    expect(rpcSchemas['conversations.handoff'].params.parse({ id: '11223344-0000-4000-8000-000000000001', agent: 'codex', note: '', stopRunning: false, modelProvider: null }).modelProvider).toBeNull()
  })
})
