import { AGENT_KINDS, canReuseConversation, type AgentKind, type Conversation, type Node } from '@conclave/protocol'
import { getLocale, t } from './i18n'
import { conversationGlyph } from './conversation-state'
import { agentLabel } from './labels'
import type { Preferences } from './preferences'
import { primaryProjectName, projectName } from './components/ProjectPicker'

export type ConversationHistoryEntry = { kind: 'single'; value: Conversation }
type GroupBy = Preferences['conversationGroup']
type SortBy = Preferences['conversationSort']
export type ConversationHistoryGroup = {
  key: string; label: string | null; rank: number; items: ConversationHistoryEntry[]; project?: string; agent?: AgentKind
}

export const LINE_FILTERS = ['all', 'running', 'waiting', 'review'] as const
export type LineFilter = typeof LINE_FILTERS[number]
const RECENT_LINE_MS = 24 * 60 * 60 * 1000

export function lineStatus(conversation: Conversation, unseen: boolean, now: number): Exclude<LineFilter, 'all'> | 'idle' {
  const glyph = conversationGlyph(conversation, unseen)
  if (!conversation.nodeOffline && (glyph === 'awaiting' || conversation.chat?.request)) return 'waiting'
  if (!conversation.nodeOffline && glyph === 'running') return 'running'
  const recent = now - conversation.updatedAt < RECENT_LINE_MS
  if (unseen || (glyph === 'idle' && recent && (conversation.providerSessionId || conversation.chat?.turn === 'idle' || conversation.lastExit?.code === 0))) return 'review'
  return 'idle'
}

export function historyByStatus(entries: readonly ConversationHistoryEntry[], unseen: Readonly<Record<string, true>>, now: number) {
  const statuses = { all: entries, running: Array<ConversationHistoryEntry>(), waiting: Array<ConversationHistoryEntry>(), review: Array<ConversationHistoryEntry>() }
  for (const entry of entries) {
    const status = lineStatus(entry.value, Boolean(unseen[entry.value.id]), now)
    if (status !== 'idle') statuses[status].push(entry)
  }
  return statuses
}

export function toggleLineFilter(current: LineFilter, next: LineFilter): LineFilter {
  return current === next ? 'all' : next
}

export function lineNodeLabel(nodeId: string, nodes: readonly Pick<Node, 'id' | 'label'>[]): string {
  return nodeId === 'local' ? t('WorkflowSettings.transportLocal') : nodes.find(node => node.id === nodeId)?.label ?? nodeId
}

export const historyKey = (entry: ConversationHistoryEntry): string => `${entry.kind}:${entry.value.id}`

export function conversationHistory(conversations: Record<string, Conversation>): ConversationHistoryEntry[] {
  return Object.values(conversations)
    .filter((conversation) => canReuseConversation(conversation) && conversation.deletion?.state !== 'running')
    .map((value) => ({ kind: 'single', value }))
}

export function historyMatches(entry: ConversationHistoryEntry, query: string): boolean {
  const needle = query.toLocaleLowerCase()
  const fields = [entry.value.title, ...entry.value.projectPaths.map(projectName), entry.value.origin?.source ?? '']
  return fields.some((text) => text.toLocaleLowerCase().includes(needle))
}

export function historyGroupOf(entry: ConversationHistoryEntry, by: Exclude<GroupBy, 'none'>, nodes: readonly Pick<Node, 'id' | 'label'>[] = []): { label: string; rank: number } {
  if (by === 'project') return { label: primaryProjectName(entry.value.projectPaths), rank: entry.value.projectPaths.length > 0 ? 0 : 1 }
  if (by === 'agent') return { label: agentLabel(entry.value.agent), rank: AGENT_KINDS.indexOf(entry.value.agent) }
  if (by === 'node') {
    const node = entry.value.nodeId ?? 'local'
    return { label: lineNodeLabel(node, nodes), rank: node === 'local' ? 0 : 1 }
  }
  const running = Boolean(entry.value.sessionId)
  return running ? { label: t('ConversationList.running'), rank: 0 } : { label: t('ConversationList.stopped'), rank: 1 }
}

export function sortHistory(entries: readonly ConversationHistoryEntry[], sort: SortBy): ConversationHistoryEntry[] {
  return [...entries].sort((a, b) => {
    const order = sort === 'recent' ? b.value.updatedAt - a.value.updatedAt
      : sort === 'created' ? b.value.createdAt - a.value.createdAt
        : a.value.title.localeCompare(b.value.title, getLocale())
    return order || historyKey(a).localeCompare(historyKey(b))
  })
}

export function arrangeHistory(entries: readonly ConversationHistoryEntry[], by: GroupBy, sort: SortBy, nodes: readonly Pick<Node, 'id' | 'label'>[] = []): ConversationHistoryGroup[] {
  const sorted = sortHistory(entries, sort)
  const pinned = sorted.filter((entry) => entry.value.pinnedAt != null)
  const rest = sorted.filter((entry) => entry.value.pinnedAt == null)
  const top: ConversationHistoryGroup[] = pinned.length ? [{ key: 'pinned', label: t('ConversationList.pinned'), rank: -1, items: pinned }] : []
  if (by === 'none') return rest.length ? [...top, { key: 'all', label: null, rank: 0, items: rest }] : top
  const groups = new Map<string, ConversationHistoryGroup>()
  for (const entry of rest) {
    const { label, rank } = historyGroupOf(entry, by, nodes)
    const project = by === 'project' ? entry.value.projectPaths[0] : undefined
    const agent = by === 'agent' && entry.kind === 'single' ? entry.value.agent : undefined
    const key = by === 'node' ? `node:${entry.value.nodeId ?? 'local'}` : `group:${label}`
    const group = groups.get(key) ?? { key, label, rank, items: [], ...(project ? { project } : {}), ...(agent ? { agent } : {}) }
    group.items.push(entry)
    groups.set(key, group)
  }
  return [...top, ...[...groups.values()].sort((a, b) => a.rank - b.rank || (a.label ?? '').localeCompare(b.label ?? '', getLocale()))]
}

export function shownHistoryRows(items: ConversationHistoryEntry[], selected: string | null, limit: number): ConversationHistoryEntry[] {
  return items.filter((entry, index) => index < limit || historyKey(entry) === selected)
}
