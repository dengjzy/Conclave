import { canReuseConversation, type Conversation, type FolderChanges } from '@conclave/protocol'
import { t } from '../i18n'
import { ConversationFileProvider } from '../chat-file-scope'
import { GitInspector } from './GitInspector'
import { useEffect, useState, type ReactNode } from 'react'
import { pathShortener, usePlans } from '../chat-state'
import { clearInspectorFile, setConversationInspectorOpen, setConversationInspectorTab, showConversationPlan, showInspectorFile, useCore } from '../core-store'
import { ProjectGroups, ProjectRow, useProjectHeads } from './BranchStatus'
import { ChatPlanView } from './ChatPlan'
import { ChangedFiles, CommitList, FileDiffView, GIT_TABS, InspectorPanel, useFocusCount, type InspectorTab } from './Inspector'
import { projectName } from './ProjectPicker'
import { WireLogView } from './WireLogView'
import { LineBridgeInspector } from './LineBridgeInspector'
import type { ChatEdit, InspectorFile } from '../inspector-file'
import { DiffCommentConversation } from './DiffComments'
import { ContextReceiptPanel } from './ContextReceiptPanel'

// Read again whenever the conversation changes (every agent turn and exit), the window regains
// focus, or the user refreshes. An older core without the method has nothing to show.
export function useFolderChanges(id: string, updatedAt: number, refreshCount: number, enabled: boolean): FolderChanges[] | null {
  const gitRevision = useCore((state) => state.gitRevision)
  const rpc = useCore((state) => state.rpc)
  const focusCount = useFocusCount()
  const [changes, setChanges] = useState<{ id: string; changes: FolderChanges[] } | null>(null)
  useEffect(() => {
    if (!rpc || !enabled) return
    let current = true
    void rpc.call('conversations.changes', { id })
      .catch(() => [])
      .then((found) => {
        if (current) setChanges({ id, changes: found })
      })
    return () => {
      current = false
    }
  }, [rpc, id, updatedAt, focusCount, refreshCount, gitRevision, enabled])
  return changes?.id === id ? changes.changes : null
}

function ChangeList({ changes, onOpen }: { changes: FolderChanges[] | null; onOpen: (project: string, file: string) => void }) {
  if (changes === null) return <p className="inspector-empty muted">{t('ConversationInspector.loadingChanges')}</p>
  const repos = changes.filter((folder) => folder.head !== null || folder.files.length > 0)
  if (repos.length === 0) return <p className="inspector-empty muted">{t('ConversationInspector.thisConversationSProjectIsNotInA')}</p>
  return (
    <div className="branch-status inspector-repos">
      <ProjectGroups items={repos}>
        {(folder, primary) => (
          <section key={folder.path} className="branch-status-project inspector-repo" data-primary={primary || undefined} aria-label={projectName(folder.path)}>
            <ProjectRow path={folder.path} branch={folder.branch} />
            {folder.commits === null
              ? <p className="inspector-row-empty">{t('ConversationInspector.noStartingCommitWasRecordedForThisConversation')}</p>
              : <CommitList commits={folder.commits} label={t('ConversationInspector.commitsInThisConversation')} />}
            <ChangedFiles label={t('ConversationInspector.uncommittedChanges')} files={folder.files} empty={t('ConversationInspector.noUncommittedChanges')} onOpen={(file) => onOpen(folder.path, file)} />
          </section>
        )}
      </ProjectGroups>
      <p className="branch-status-note">{t('ConversationInspector.youShareTheProjectDirectoryUncommittedChangesMay')}</p>
    </div>
  )
}

type EmbeddedInspector = {
  tab: InspectorTab
  plan: string | null
  file: InspectorFile | null
  onTab: (tab: InspectorTab) => void
  onPlan: (key: string | null) => void
  onFile: (project: string, file: string) => void
  onBack: () => void
  onRevealEdit: (edit: ChatEdit) => void
  onClose: () => void
}
export function ConversationInspector({ conversation, widthRatio, onWidthRatioChange, wire = false, owner, embedded }: {
  conversation: Conversation
  owner?: ReactNode
  wire?: boolean
} & (
  | { embedded: EmbeddedInspector; widthRatio?: never; onWidthRatioChange?: never }
  | { embedded?: never; widthRatio: number; onWidthRatioChange: (ratio: number) => void }
)) {
  const rpc = useCore((state) => state.rpc)
  const wanted = useCore((state) => embedded ? embedded.tab : state.conversationInspectorTab)
  const selectedPlan = useCore((state) => embedded ? embedded.plan : state.conversationPlan)
  const plans = usePlans(conversation.id)
  const git = conversation.projectPaths.length > 0 && (!conversation.nodeId || conversation.nodeId === 'local')
  const bridge = rpc?.features.includes('line-bridge') && canReuseConversation(conversation)
  const tabs: InspectorTab[] = [
    ...(git ? GIT_TABS : []), ...(plans.length > 0 ? ['plan' as const] : []),
    ...(bridge ? ['index', 'exits'] as const : []), ...(wire ? ['wire' as const] : []),
    ...(rpc?.features.includes('context-receipt') ? ['context' as const] : [])
  ]
  const tab = tabs.includes(wanted) ? wanted : (tabs[0] ?? 'changes')
  const [refreshCount, setRefreshCount] = useState(0)
  const [gitMaximized, setGitMaximized] = useState(false)
  useEffect(() => { setGitMaximized(false) }, [wanted, conversation.id])

  const selected = useCore((state) => embedded ? embedded.file : state.inspectorFile?.kind === 'conversation' && state.inspectorFile.id === conversation.id ? state.inspectorFile : null)
  const changes = useFolderChanges(conversation.id, conversation.updatedAt, refreshCount, git && tab === 'changes')
  const heads = useProjectHeads({ kind: 'conversation', id: conversation.id }, conversation.updatedAt, refreshCount, git && tab === 'branch')
  const fileCount = changes?.reduce((sum, folder) => sum + folder.files.length, 0) ?? 0
  return (
    <InspectorPanel
      label={t('ConversationInspector.conversationInspector')}
      owner={owner}
      maximized={tab === 'branch' && gitMaximized}
      ratio={widthRatio}
      onRatioChange={onWidthRatioChange}
      tabs={tabs}
      tab={tab}
      onTab={embedded?.onTab ?? setConversationInspectorTab}
      fileCount={fileCount}
      onRefresh={() => setRefreshCount((count) => count + 1)}
      onClose={embedded?.onClose ?? (() => setConversationInspectorOpen(false))}
    >
      <DiffCommentConversation.Provider value={conversation.id}>
        {bridge && <LineBridgeInspector key={conversation.id} conversation={conversation} tab={tab === 'index' || tab === 'exits' ? tab : null} refresh={refreshCount} />}
        {tab === 'index' || tab === 'exits' ? null : tab === 'context' && rpc ? (
          <ContextReceiptPanel key={conversation.id} rpc={rpc} id={conversation.id} updatedAt={conversation.updatedAt} refresh={refreshCount} />
        ) : tab === 'wire' ? (
          <WireLogView conversationId={conversation.id} />
        ) : tab === 'plan' ? (
          <ConversationFileProvider conversation={conversation}>
            <ChatPlanView conversationId={conversation.id} plans={plans} selected={selectedPlan} onSelect={embedded?.onPlan ?? showConversationPlan} />
          </ConversationFileProvider>
        ) : tab === 'branch' ? (
          <GitInspector target={{ kind: 'conversation', id: conversation.id }} heads={heads} updatedAt={conversation.updatedAt} refresh={refreshCount} maximized={gitMaximized} onMaximize={() => setGitMaximized((value) => !value)} />
        ) : selected && rpc ? (
          <FileDiffView
            file={pathShortener([selected.project])(selected.file)}
            loadKey={`${conversation.id}\0${selected.project}\0${selected.file}\0${selected.revision}\0${refreshCount}`}
            commentKey={`conversation:${conversation.id}\0${selected.project}\0${selected.file}`}
            load={() => rpc.call('conversations.diff', { id: conversation.id, project: selected.project, file: selected.file })}
            onBack={embedded?.onBack ?? clearInspectorFile}
            onRevealEdit={embedded?.onRevealEdit}
            edit={selected.edit}
          />
        ) : (
          <ChangeList changes={changes} onOpen={embedded?.onFile ?? ((project, file) => showInspectorFile('conversation', conversation.id, project, file))} />
        )}
      </DiffCommentConversation.Provider>
    </InspectorPanel>
  )
}
