import { AgentKind } from '@conclave/protocol'
import { z } from 'zod'

const STORAGE_KEY = 'conclave.detectedAgentsByNode'
const NodeAgents = z.record(z.string(), z.array(AgentKind).nullable().catch(null))

function readCache(): Record<string, AgentKind[] | null> {
  try {
    const parsed = NodeAgents.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

export function loadCachedNodeAgents(nodeId: string): readonly AgentKind[] | null {
  const cached = readCache()
  return Object.hasOwn(cached, nodeId) ? cached[nodeId] ?? null : null
}

export function saveCachedNodeAgents(nodeId: string, agents: readonly AgentKind[]): void {
  try {
    const cached = { ...readCache(), [nodeId]: agents }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cached))
  } catch {
    // Storage can be unavailable or full.
  }
}

export function clearCachedNodeAgents(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable.
  }
}
