import { canReuseConversation, spaceIdOf, type Conversation } from '@conclave/protocol'
import { lineDisplayStatus, statusBucket, type LineDisplayStatus, type StatusBucket } from './line-status'

const PEER_LINE_SOURCE = 'conclave://line'

// Lines an agent spawned with `conclave line` live inside the Line that spawned them, not beside it.
export function peerParentId(conversation: Conversation, conversations: Readonly<Record<string, Conversation>>): string | null {
  const origin = conversation.origin
  if (origin?.source !== PEER_LINE_SOURCE) return null
  const parentId = origin.externalId
  if (!parentId || parentId === conversation.id) return null
  const parent = conversations[parentId]
  // A parent that is gone or being deleted drops the child back to the top level so no Line is lost.
  if (!parent || parent.workflowManaged || parent.deletion?.state === 'running') return null
  return spaceIdOf(parent) === spaceIdOf(conversation) ? parentId : null
}

export function rootPeerParentId(id: string, conversations: Readonly<Record<string, Conversation>>): string | null {
  const seen = new Set<string>([id])
  let current = conversations[id]
  let root: string | null = null
  while (current) {
    const parentId = peerParentId(current, conversations)
    if (!parentId || seen.has(parentId)) return root
    root = parentId
    seen.add(parentId)
    current = conversations[parentId]
  }
  return root
}

export function isEmbeddedPeerChild(conversation: Conversation, conversations: Readonly<Record<string, Conversation>>): boolean {
  return rootPeerParentId(conversation.id, conversations) !== null
}

export function isActivePeerChild(child: Conversation, parentId: string, conversations: Readonly<Record<string, Conversation>>): boolean {
  return child.id !== parentId && canReuseConversation(child) && child.archivedAt == null && child.deletion?.state !== 'running'
    && rootPeerParentId(child.id, conversations) === parentId
}

export function peerChildrenOf(parentId: string, conversations: Readonly<Record<string, Conversation>>): Conversation[] {
  return Object.values(conversations)
    .filter(child => isActivePeerChild(child, parentId, conversations))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export function aggregateLineStatus(parent: Conversation, children: readonly Conversation[], unseen: Readonly<Record<string, true>>): LineDisplayStatus {
  const statuses = [parent, ...children].map(line => lineDisplayStatus(line, Boolean(unseen[line.id])))
  if (statuses.includes('awaiting')) return 'awaiting'
  if (statuses.includes('running')) return 'running'
  return statuses.includes('unread') ? 'unread' : 'idle'
}

export function aggregateStatusBucket(parent: Conversation, children: readonly Conversation[], unseen: Readonly<Record<string, true>>): StatusBucket {
  const buckets = [parent, ...children].map(line => statusBucket(line, Boolean(unseen[line.id])))
  if (buckets.includes('running')) return 'running'
  return buckets.includes('unread') ? 'unread' : 'idle'
}

export function peerChildCounts(children: readonly Conversation[], unseen: Readonly<Record<string, true>>): { total: number; running: number; awaiting: number; unread: number } {
  const counts = { total: children.length, running: 0, awaiting: 0, unread: 0 }
  for (const child of children) {
    const status = lineDisplayStatus(child, Boolean(unseen[child.id]))
    if (status !== 'idle') counts[status] += 1
  }
  return counts
}
