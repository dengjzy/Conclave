import type { Conversation } from '@conclave/protocol'

export const STATUS_BUCKETS = ['running', 'unread', 'idle'] as const
export type StatusBucket = typeof STATUS_BUCKETS[number]
export type LineDisplayStatus = StatusBucket | 'awaiting'

export function lineAwaitsInput(conversation: Conversation): boolean {
  return !conversation.nodeOffline && (conversation.chat?.turn === 'awaiting' || Boolean(conversation.chat?.request))
}

export function statusBucket(conversation: Conversation, unseen: boolean): StatusBucket {
  if (!conversation.nodeOffline && (conversation.starting || conversation.chat?.turn === 'running' || conversation.delegation?.open)) return 'running'
  if (lineAwaitsInput(conversation) || unseen || (conversation.sessionId === null && (conversation.lastExit?.code ?? 0) !== 0)) return 'unread'
  return 'idle'
}

export function lineDisplayStatus(conversation: Conversation, unseen: boolean): LineDisplayStatus {
  return lineAwaitsInput(conversation) ? 'awaiting' : statusBucket(conversation, unseen)
}
