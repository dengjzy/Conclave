import { canReuseConversation, type AgentKind, type Conversation } from '@conclave/protocol'
import { currentInstalledAgents } from './installed-agents'

// Use the most recent independent conversation in the active space.
export function defaultAgent(conversations: readonly Conversation[]): AgentKind | null {
  const latest = conversations.filter(canReuseConversation)
    .sort((a, b) => b.createdAt - a.createdAt)[0]
  const wanted = latest?.agent
  const installed = currentInstalledAgents()
  if (wanted && installed.includes(wanted)) return wanted
  return installed.length === 1 ? installed[0]! : null
}
