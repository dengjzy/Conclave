import { useEffect, useMemo } from 'react'
import type { AgentKind, ChatCatalog, ChatModel } from '@conclave/protocol'
import { useShallow } from 'zustand/react/shallow'
import { agentCatalogKey, loadCachedAgentCatalog } from './agent-catalog-cache'
import { agentCatalogStateKey, requestAgentCatalog, useActiveSpace, useCore } from './core-store'

export { agentCatalogScope } from './core-store'

// A model and effort picked for an agent to start in; absent is its default.
export type ModelChoice = { model?: string; effort?: string }

export function useAgentCatalogState(agent: AgentKind | null, enabled: boolean, nodeId = 'local') {
  const rpc = useCore(s => s.rpc)
  const { space } = useActiveSpace()
  const stateKey = useCore(s => agent && agentCatalogStateKey(s, nodeId, agent))
  const status = useCore(s => stateKey ? s.agentCatalogStates[stateKey] : undefined)
  const known = useCore(s => agent && s.agentCatalogs[agentCatalogKey(nodeId, agent)])
  const catalog = useMemo(() => known ?? (agent && loadCachedAgentCatalog(nodeId, agent)), [agent, nodeId, known])
  useEffect(() => {
    if (agent && enabled && rpc) requestAgentCatalog(agent, nodeId, space.id)
  }, [agent, enabled, rpc, nodeId, space.id, stateKey])
  const loading = Boolean(agent && enabled && rpc && (status === undefined || status === 'loading'))
  return {
    catalog, loading, unavailable: Boolean(agent && (!enabled || !rpc || status === 'unavailable')),
    refresh: () => { if (agent && enabled) requestAgentCatalog(agent, nodeId, space.id, true) }
  }
}

export function useAgentCatalog(agent: AgentKind | null, enabled: boolean, nodeId?: string): ChatCatalog | null | undefined {
  const { catalog, loading } = useAgentCatalogState(agent, enabled, nodeId)
  return catalog ?? (loading ? undefined : null)
}

// Group creation needs the same catalog snapshot for its labels and submitted choices.
export function useAgentCatalogs(agents: readonly AgentKind[]): Partial<Record<AgentKind, ChatCatalog | null>> {
  const rpc = useCore(s => s.rpc)
  const { space } = useActiveSpace()
  const unique = [...new Set(agents)].sort()
  const scopes = useCore(useShallow(s => unique.map(agent => agentCatalogStateKey(s, 'local', agent))))
  const catalogs = useCore(s => s.agentCatalogs)
  const states = useCore(s => s.agentCatalogStates)
  useEffect(() => {
    if (rpc) for (const agent of unique) requestAgentCatalog(agent, 'local', space.id)
  }, [rpc, scopes, space.id])
  const result: Partial<Record<AgentKind, ChatCatalog | null>> = {}
  for (const [index, agent] of unique.entries()) {
    const catalog = catalogs[agentCatalogKey('local', agent)]
    const scope = scopes[index]
    if (catalog) result[agent] = catalog
    else if (scope && states[scope] === 'unavailable') result[agent] = null
  }
  return result
}

export type ResolvedModel = {
  defaultModel: ChatModel | undefined
  // The model it will run: the one picked, else the default.
  model: ChatModel | undefined
  // The one picked, when the catalog lists it; undefined is the default.
  modelId: string | undefined
  efforts: readonly string[]
  effort: string | undefined
}

// A choice as the catalog can take it: a model it lists, an effort that model takes.
export function resolveModel(catalog: ChatCatalog | null | undefined, choice: ModelChoice): ResolvedModel {
  const defaultModel = catalog?.models.find((each) => each.isDefault)
  const picked = catalog?.models.find((each) => each.id === choice.model)
  const model = picked ?? defaultModel
  const efforts = model?.efforts ?? []
  return {
    defaultModel,
    model,
    modelId: picked?.id,
    efforts,
    effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : undefined
  }
}
