import type { DatabaseSync } from 'node:sqlite'
import type { ModelProviderInput, ProviderRoute } from '@conclave/protocol'

export const retiredProviderId = 'historical-plan'
export const retiredProviderReason = 'model-providers-retired'
export const retiredProviderInput: ModelProviderInput = {
  id: null, name: 'Historical plan', preset: 'custom', agents: ['claude'], apiKey: 'fixture-only',
  anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'api_key', env: {} }, openai: null,
  models: [{ id: 'historical-model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
  defaultModel: 'historical-model', smallModel: 'historical-model'
}
export const historicalStageRoute: ProviderRoute = {
  providerId: retiredProviderId, name: retiredProviderInput.name, wire: 'anthropic', baseUrl: 'http://127.0.0.1:4000',
  anthropic: retiredProviderInput.anthropic ?? null, key: 'historical-route',
  models: retiredProviderInput.models, defaultModel: retiredProviderInput.defaultModel, smallModel: retiredProviderInput.smallModel
}

export function markHistoricallyRouted(db: DatabaseSync, id: string): void {
  db.prepare('UPDATE conversations SET model_provider = ? WHERE id = ?').run(retiredProviderId, id)
}
