import assert from 'node:assert/strict'
import test from 'node:test'
import { refreshedStats, runStats, validateRating } from '../src/ratings.mjs'

const row = { node_id: 'local', agent: 'claude', model: 'm', role: 'implement', started_at: '2026-01-01T00:00:00Z' }

test('only judged runs contribute to first-pass rate; missing cost, votes and tokens are distinct from zero', () => {
  const groups = runStats([
    { ...row, first_judgment: 'accepted', rating: 5, completed_at: '2026-01-01T00:00:02Z',
      usage_json: '{"totalTokens":200,"turns":1}', cost_usd: 0.02, saved_tokens_est: 48000 },
    { ...row, first_judgment: 'changes', completed_at: '2026-01-01T00:00:06Z' }, row, { ...row, role: 'review' },
  ])
  assert.deepEqual(groups[0], { nodeId: 'local', agent: 'claude', model: 'm', role: 'implement', runs: 3,
    decided: 2, firstPassRate: 0.5, medianDurationMs: 4000, averageTokens: 200, averageCostUsd: 0.02,
    pricedRuns: 1, savedTokensEst: 48000, averageRating: 5 })
  assert.equal(groups[1].averageTokens, null)
  assert.equal(groups[1].firstPassRate, null)
  assert.equal(validateRating(null), null)
  assert.equal(validateRating(5), 5)
  for (const value of [undefined, 0, 2.5, 6, '4']) assert.throws(() => validateRating(value), { status: 400 })
})

test('only attributes Core usage with a matching local provider session and full pricing coverage', async () => {
  const costs = []
  const store = { statsRuns: () => [{ ...row, id: 'x', provider_session_id: 'actual' }], setRunCost: (...v) => costs.push(v) }
  const core = { request: async method => method === 'usage.history' ? { sessions: [
    { agent: 'claude', session: 'wrong', requests: 1, priced: 1, costUsd: 30 },
    { agent: 'claude', session: 'actual', requests: 3, priced: 1, costUsd: 8 },
    { agent: 'claude', session: 'actual', requests: 3, priced: 3, costUsd: 0.09 },
  ] } : [{ agent: 'claude', model: 'm', runs: 2 }] }
  const stats = await refreshedStats(store, core)
  assert.deepEqual(costs, [['x', 0.09]])
  assert.equal(stats.coreAgentStats[0].runs, 2)
})
