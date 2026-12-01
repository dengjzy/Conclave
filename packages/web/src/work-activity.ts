import type { AgentKind, Conversation, ConversationDoing } from '@conclave/protocol'
import { toolLabel } from './chat-tools'
import { agentLabel } from './labels'

export type WorkActivity = {
  state: 'running' | 'awaiting'
  workers: { agent: AgentKind; name: string }[]
  // What the first of them is doing, or asked.
  detail: string | null
}

export function doingText(doing: ConversationDoing | null | undefined): string | null {
  if (!doing) return null
  return doing.tool ? `${toolLabel(doing.tool)} ${doing.title}`.trim() : doing.title
}

export function conversationActivity(conversation: Conversation | undefined, agent: AgentKind, name = agentLabel(agent)): WorkActivity | null {
  if (!conversation?.sessionId) return null
  const turn = conversation.chat?.turn
  if (turn === 'awaiting') return { state: 'awaiting', workers: [{ agent, name }], detail: conversation.chat?.request?.title || null }
  if (turn === 'running' || conversation.starting) return { state: 'running', workers: [{ agent, name }], detail: doingText(conversation.chat?.doing) }
  return null
}
