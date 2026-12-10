import { ChatCatalog, type AgentKind } from '@conclave/protocol'

const storageKey = 'conclave.agentCatalogsByNode'

export function agentCatalogKey(nodeId: string, agent: AgentKind): string {
  return `${nodeId}:${agent}`
}

function readCatalogs(): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? Object.fromEntries(Object.entries(saved)) : {}
  } catch {
    return {}
  }
}

export function loadCachedAgentCatalogs(): Record<string, ChatCatalog> {
  const catalogs: Record<string, ChatCatalog> = {}
  for (const [key, value] of Object.entries(readCatalogs())) {
    const parsed = ChatCatalog.safeParse(value)
    if (key.includes(':') && parsed.success) catalogs[key] = parsed.data
  }
  return catalogs
}

export function loadCachedAgentCatalog(nodeId: string, agent: AgentKind): ChatCatalog | null {
  const parsed = ChatCatalog.safeParse(readCatalogs()[agentCatalogKey(nodeId, agent)])
  return parsed.success ? parsed.data : null
}

export function saveCachedAgentCatalog(nodeId: string, agent: AgentKind, catalog: ChatCatalog): void {
  try {
    const updated = { ...readCatalogs(), [agentCatalogKey(nodeId, agent)]: catalog }
    localStorage.setItem(storageKey, JSON.stringify(updated))
  } catch {
    // The in-memory catalog remains available when storage is full or disabled.
  }
}

export function clearCachedAgentCatalogs(): void {
  try {
    localStorage.removeItem(storageKey)
  } catch {
    // Storage can be unavailable.
  }
}
