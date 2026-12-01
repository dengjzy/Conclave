import { t } from './i18n'
import { isHelper, type AgentKind, type Conversation } from '@conclave/protocol'

export type AttentionTarget = { kind: 'conversation'; id: string } | { kind: 'usage'; agent: AgentKind }
export type Notice = { title: string; body: string; target: AttentionTarget }
export type Snapshot = { conversations: Readonly<Record<string, Conversation>>; unseen: Readonly<Record<string, true>> }

export const waiting = (conversation: Conversation) => conversation.sessionId !== null && conversation.chat?.turn === 'awaiting'
// The turn is over with a question the agent asked in passing still open.
const asking = (conversation: Conversation) => conversation.sessionId !== null && conversation.chat?.turn === 'idle' && conversation.chat.request?.async === true
const working = (conversation: Conversation) => Boolean(conversation.delegation?.open) || conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
const crashed = (conversation: Conversation) => conversation.sessionId === null && (conversation.lastExit?.code ?? 0) !== 0
// Put away by the user: its agent was stopped and it takes no message until it is taken out, so
// nothing in it waits on them.
const archived = (conversation: Conversation) => conversation.archivedAt != null

export function attentionCount(s: Snapshot) {
  return Object.values(s.conversations).filter(conversation => !conversation.workflowManaged && !isHelper(conversation) && !archived(conversation) &&
    (waiting(conversation) || asking(conversation) || Boolean(s.unseen[conversation.id]))).length
}

export function noticesBetween(prev: Snapshot, next: Snapshot): Notice[] {
  const notices: Notice[] = []
  for (const conversation of Object.values(next.conversations)) {
    if (conversation.workflowManaged || isHelper(conversation) || archived(conversation)) continue
    const before = prev.conversations[conversation.id]
    if (!before || before === conversation || conversation.routineId) continue
    // A group chat's member finishes a turn every round: only one waiting on the user is told of.
    if ((conversation.discussionId || conversation.squadRunId || conversation.parentConversationId) && !(waiting(conversation) && !waiting(before))) continue
    const title = conversation.title
    const target = { kind: 'conversation', id: conversation.id } as const
    if (crashed(conversation) && !crashed(before)) {
      notices.push({ title, body: t('attention.agentExitedUnexpectedlyCodeSendAMessageTo', { value1: conversation.lastExit?.code }), target })
    } else if (waiting(conversation) && !waiting(before)) {
      notices.push({ title, body: t('attention.agentNeedsYourApprovalOrAnswer'), target })
    } else if (working(before) && !working(conversation)) {
      notices.push({ title, body: asking(conversation) ? t('attention.agentFinishedThisTurnAndHasAQuestion') : t('attention.agentFinishedThisTurn'), target })
    }
  }
  return notices
}
