import type { Conversation, GitCommit, GitStatus, ProjectHead } from '@conclave/protocol'
import { appendDraft } from './composer-drafts'
import { conversationHistory, sortHistory } from './conversation-history'
import { selectConversation } from './core-store'
import { t } from './i18n'
import { peerChildrenOf } from './peer-child-lines'
import { filterConversationsForSpace } from './workbench-filter'

export type GraphLineEntry = { conversation: Conversation; head: ProjectHead & { branch: string }; childCount: number }
export type GraphRepository = {
  key: string
  repository: string
  nodeId: string
  anchor: { kind: 'conversation'; id: string; project: string }
  lines: GraphLineEntry[]
}
export type BranchReads = ReadonlyMap<string, ProjectHead[] | null>

export function primaryMapLines(conversations: Readonly<Record<string, Conversation>>, spaceId: string): Conversation[] {
  return sortHistory(conversationHistory(filterConversationsForSpace(conversations, spaceId)), 'recent')
    .map(entry => entry.value).filter(line => line.archivedAt == null)
}

export function mapRepositories(lines: readonly Conversation[], reads: BranchReads, conversations: Readonly<Record<string, Conversation>>) {
  const groups = new Map<string, GraphRepository>()
  const offRepo: Conversation[] = []
  const unavailable: Conversation[] = []
  let loading = false
  for (const conversation of lines) {
    if (!conversation.projectPaths.length) { offRepo.push(conversation); continue }
    const heads = reads.get(conversation.id)
    if (conversation.nodeOffline || heads === null) { unavailable.push(conversation); continue }
    if (!heads) { loading = true; continue }
    // Additional projects lend context; the first Git project represents the Line.
    const head = heads.find(head => head.branch !== null)
    if (!head || head.branch === null) { offRepo.push(conversation); continue }
    const repository = head.repository ?? head.path
    const nodeId = conversation.nodeId ?? 'local'
    const key = `${nodeId}\0${repository}`
    const anchor = { kind: 'conversation' as const, id: conversation.id, project: head.path }
    const group = groups.get(key) ?? { key, repository, nodeId, anchor, lines: [] }
    group.lines.push({ conversation, head: { ...head, branch: head.branch }, childCount: peerChildrenOf(conversation.id, conversations).length })
    groups.set(key, group)
  }
  const repositories = [...groups.values()]
  for (const repo of repositories) {
    repo.lines.sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt || a.conversation.id.localeCompare(b.conversation.id))
    const first = repo.lines[0]!
    repo.anchor = { kind: 'conversation', id: first.conversation.id, project: first.head.path }
  }
  return {
    repositories: repositories.sort((a, b) => b.lines[0]!.conversation.updatedAt - a.lines[0]!.conversation.updatedAt
      || a.repository.localeCompare(b.repository) || a.nodeId.localeCompare(b.nodeId)),
    offRepo, unavailable, loading
  }
}

export function attachLinesToGraph(repoLines: readonly GraphLineEntry[], status: GitStatus | null | undefined, commits: readonly GitCommit[]) {
  const uncommittedLines: GraphLineEntry[] = []
  const linesBySha = new Map<string, GraphLineEntry[]>()
  const unmatchedLines: GraphLineEntry[] = []
  const loaded = new Set(commits.map(commit => commit.sha))
  const localTips = new Map(status?.branches.filter(branch => !branch.remote).map(branch => [branch.name, branch.sha]))
  for (const line of repoLines) {
    const { head } = line
    const sameCheckout = head.path === status?.directory
    const current = sameCheckout || (!head.detached && head.branch === status?.branch)
    if (current && ((status?.changes ?? 0) > 0 || (head.changes ?? 0) > 0)) {
      uncommittedLines.push(line)
      continue
    }
    // Detached linked worktrees can be at different commits; do not confuse them with this HEAD.
    const sha = head.detached
      ? status?.branch === null && status.head && (sameCheckout || status.head.startsWith(head.branch)) ? status.head : null
      : localTips.get(head.branch)
    if (sha && loaded.has(sha)) {
      const matches = linesBySha.get(sha) ?? []
      matches.push(line)
      linesBySha.set(sha, matches)
    } else unmatchedLines.push(line)
  }
  return { uncommittedLines, linesBySha, unmatchedLines }
}

// The retired branch projection remains for WorkRunTimeline.test.ts, not for Branch Map.
export function mapBranches(lines: readonly Conversation[], reads: BranchReads) {
  const { repositories, offRepo, unavailable, loading } = mapRepositories(lines, reads, {})
  const groups = new Map<string, { key: string; repository: string; nodeId: string; branch: string; detached: boolean; lines: GraphLineEntry[] }>()
  for (const repo of repositories) for (const line of repo.lines) {
    const { branch, detached } = line.head
    const key = JSON.stringify([repo.key, branch, detached])
    const group = groups.get(key) ?? { key, repository: repo.repository, nodeId: repo.nodeId, branch, detached, lines: [] }
    group.lines.push(line)
    groups.set(key, group)
  }
  const order = (group: { branch: string; detached: boolean }) => group.detached ? 2 : group.branch === 'main' ? 0 : 1
  const branches = [...groups.values()].sort((a, b) => order(a) - order(b) || a.repository.localeCompare(b.repository)
    || a.branch.localeCompare(b.branch) || a.nodeId.localeCompare(b.nodeId))
  return { branches, offMain: offRepo, unavailable, loading }
}

// Kept for workflow-verification.test.ts; Branch Map no longer offers this action.
export function openMergeDraft(conversation: Conversation, branch: string, path: string): void {
  appendDraft(conversation.id, t('LineMap.mergePrompt', { branch, path }), conversation.draftText)
  selectConversation(conversation.id)
}
