import { HttpError } from './http.mjs'

function mean(values) { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null }
function median(values) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
}

export function validateRating(value) {
  if (value !== null && !(Number.isInteger(value) && value >= 1 && value <= 5)) throw new HttpError(400, 'Rating must be 1 to 5, or null to clear')
  return value
}

export function runStats(runs) {
  const groups = new Map()
  for (const run of runs) {
    const key = JSON.stringify([run.node_id, run.agent, run.model, run.role])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(run)
  }
  return [...groups.values()].map(rows => {
    const [sample] = rows
    const decided = rows.filter(row => row.first_judgment != null)
    const elapsed = rows.filter(row => row.completed_at).map(row => Date.parse(row.completed_at) - Date.parse(row.started_at))
    const tokens = rows.flatMap(row => {
      const usage = JSON.parse(row.usage_json || 'null')
      return row.usage_reported !== 0 && Number.isFinite(usage?.totalTokens) && usage.turns > 0 ? [usage.totalTokens] : []
    })
    const costs = rows.map(row => row.cost_usd).filter(Number.isFinite)
    return {
      nodeId: sample.node_id, agent: sample.agent, model: sample.model, role: sample.role, runs: rows.length, decided: decided.length,
      firstPassRate: decided.length ? decided.filter(row => row.first_judgment === 'accepted').length / decided.length : null,
      medianDurationMs: median(elapsed.filter(value => value >= 0)), averageTokens: mean(tokens),
      averageCostUsd: mean(costs), pricedRuns: costs.length,
      savedTokensEst: rows.reduce((sum, row) => sum + (row.saved_tokens_est ?? 0), 0),
      averageRating: mean(rows.map(row => row.rating).filter(Number.isFinite)),
    }
  })
}

export async function refreshedStats(store, core) {
  // Core usage.history is local to that node. Only apply a cost to a unique native session match.
  const [usage, agents] = await Promise.allSettled([
    core.request('usage.history', { range: 90, timeZone: 'UTC', source: 'conclave' }),
    core.request('agents.stats', {}),
  ])
  if (usage.status === 'fulfilled') {
    const runs = store.statsRuns()
    const sessions = runs.filter(run => run.node_id === 'local' && run.provider_session_id)
    for (const cost of usage.value.sessions) {
      const matches = sessions.filter(run => run.agent === cost.agent && run.provider_session_id === cost.session)
      if (matches.length === 1 && cost.requests > 0 && cost.priced === cost.requests && Number.isFinite(cost.costUsd)) {
        store.setRunCost(matches[0].id, cost.costUsd)
      }
    }
  }
  return { groups: runStats(store.statsRuns()), coreAgentStats: agents.status === 'fulfilled' ? agents.value : [],
    coreUsageAvailable: usage.status === 'fulfilled' }
}
