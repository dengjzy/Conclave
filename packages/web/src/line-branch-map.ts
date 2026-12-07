import type { Conversation, ProjectHead } from '@conclave/protocol'
import { appendDraft } from './composer-drafts'
import { selectConversation } from './core-store'
import { t } from './i18n'

type BranchLine = { conversation: Conversation; head: ProjectHead & { branch: string } }
type BranchGroup = { key: string; repository: string; nodeId: string; branch: string; detached: boolean; lines: BranchLine[] }
export type BranchReads = ReadonlyMap<string, ProjectHead[] | null>

export function mapBranches(lines: readonly Conversation[], reads: BranchReads) {
  const groups = new Map<string, BranchGroup>()
  const offMain: Conversation[] = []
  const unavailable: Conversation[] = []
  let loading = false
  for (const conversation of lines) {
    if (!conversation.projectPaths.length) { offMain.push(conversation); continue }
    const heads = reads.get(conversation.id)
    if (conversation.nodeOffline || heads === null) { unavailable.push(conversation); continue }
    if (!heads) { loading = true; continue }
    // The primary Git project represents the Line even when additional folders lend it context.
    const head = heads.find(head => head.branch)
    if (!head?.branch) { offMain.push(conversation); continue }
    const { branch, detached } = head
    const repository = head.repository ?? head.path
    const nodeId = conversation.nodeId ?? 'local'
    const key = JSON.stringify([repository, nodeId, branch, detached])
    const group = groups.get(key) ?? { key, repository, nodeId, branch, detached, lines: [] }
    group.lines.push({ conversation, head: { ...head, branch } })
    groups.set(key, group)
  }
  const order = (group: BranchGroup) => group.branch === 'main' && !group.detached ? 0 : group.detached ? 2 : 1
  return {
    branches: [...groups.values()].sort((a, b) => order(a) - order(b) || a.repository.localeCompare(b.repository) || a.branch.localeCompare(b.branch) || a.nodeId.localeCompare(b.nodeId)),
    offMain, unavailable, loading
  }
}

export function openMergeDraft(conversation: Conversation, branch: string, path: string): void {
  appendDraft(conversation.id, t('LineMap.mergePrompt', { branch, path }), conversation.draftText)
  selectConversation(conversation.id)
}
