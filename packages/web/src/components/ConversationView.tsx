import type { ConversationPane } from './conversation-pane'
import { t, tr } from '../i18n'
import { RouteBadge } from './RouteBadge'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useChat, usePlans } from '../chat-state'
import { closeConversationTab, selectConversation, setConversationInspectorOpen, setSelectedChild, useCore, useWireLogShown } from '../core-store'
import { conversationState } from '../conversation-state'
import { agentLabel } from '../labels'
import { primaryProjectName } from './ProjectPicker'
import { BranchStatus } from './BranchStatus'
import { SourceLink } from './SourceLink'
import { ConversationChat } from './ConversationChat'
import { ConversationInspector } from './ConversationInspector'
import { ConversationStatus } from './ConversationStatus'
import { beginHandoff, forkConversation, newConversationFrom, renameConversation, useReuseConversationSupported } from './ConversationActions'
import { CloseIcon, CopyIcon, ForkIcon, InspectorIcon } from './icons'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { DEFAULT_SIDE_PANEL_RATIO } from './side-panel-size'
import { TitleEditor } from './TitleEditor'
import { canReuseConversation, type AgentKind, type Conversation } from '@conclave/protocol'
import { useHandoffReceipts } from '../chat-handoff'
import { useNodeLabel } from '../workspace-nodes'
import { LinePeerMenu } from './LinePeerMenu'
import { LineOriginBadge } from './LineOriginBadge'
import { LineChildPanel } from './LineChildPanel'
import { LineStatusMark } from './LineStatusMark'
import { aggregateLineStatus, peerChildrenOf } from '../peer-child-lines'

// Where a fork came from: a way back while the source is still here.
function ForkOrigin({ id }: { id: string }) {
  const source = useCore((state) => state.conversations[id])
  return (
    <span className="muted conversation-origin">
      {source
        ? <>{tr('ConversationView.forkedFrom', { value1: <button type="button" className="link-button" onClick={() => selectConversation(id)}>{source.title}</button> })}</>
        : t('ConversationView.forkedFromADeletedConversation')}
    </span>
  )
}

function HandoffOrigin({ id }: { id: string }) {
  const source = useCore(state => state.conversations[id])
  const label = useNodeLabel(source?.nodeId)
  return source && <button type="button" className="link-button muted conversation-origin" title={source.title} onClick={() => selectConversation(id)}>{t('Nodes.handoffSource', { node: label })}</button>
}

export function useConversationPanel(conversation: Conversation | undefined) {
  const id = conversation?.id ?? ''
  const plans = usePlans(id)
  const wire = useWireLogShown()
  // A managed workspace is Conclave's own scratch folder: nothing of the user's to compare, but the
  // inspector still shows the agent's plans.
  const inspectable = (conversation?.projectPaths.length ?? 0) > 0
  const bridge = useCore(state => state.rpc?.features.includes('line-bridge'))
  const hasPanel = Boolean(conversation && (!conversation.nodeId || conversation.nodeId === 'local' || (bridge && canReuseConversation(conversation))))
  const hint = inspectable ? t('ConversationView.viewChanges') : plans.length > 0 ? t('ConversationView.viewPlan') : wire ? t('ConversationView.viewRawData') : t('ConversationView.inspector')
  return { hasPanel, wire, hint }
}

// One conversation: the whole pane, or, in a split, one of its two columns (pane), whose header
// says which and closes the column rather than the conversation. A split's inspector is its own.
export function ConversationView({ id, pane, onClose }: { id: string; onClose?: () => void; pane?: ConversationPane & { onClose: () => void } }) {
  const conversations = useCore(state => state.conversations)
  const conversation = conversations[id]
  const children = useMemo(() => peerChildrenOf(id, conversations), [id, conversations])
  const selectedChildId = useCore(state => state.selectedChildByParent[id])
  const unseen = useCore(state => state.unseen)
  const inspectorOpen = useCore(state => state.conversationInspectorOpen)
  const selectedChild = children.find(child => child.id === selectedChildId)
  const activeChild = !pane && !inspectorOpen ? selectedChild : undefined
  useEffect(() => {
    if (selectedChildId && (!selectedChild || (!pane && inspectorOpen))) setSelectedChild(id, null)
  }, [id, selectedChildId, selectedChild, pane, inspectorOpen])
  const [firstChild, ...otherChildren] = children
  const childStatus = firstChild ? aggregateLineStatus(firstChild, otherChildren, unseen) : 'idle'
  const nodeLabel = useNodeLabel(conversation?.nodeId)
  const bridge = useCore(state => state.rpc?.features.includes('line-bridge'))
  const forkSupported = useCore(state => state.rpc?.features.includes('conversation-fork'))
  const forkPoint = useChat(state => state[id]?.items.findLast(item => item.kind === 'turn'))
  const handoffOrigin = useHandoffReceipts(state => state[id])
  // Stable, so the chat's surface is not rebuilt on every render.
  const openHandoff = useCallback((agent?: AgentKind) => {
    const current = useCore.getState().conversations[id]
    if (current) beginHandoff(current, agent)
  }, [id])
  const [renaming, setRenaming] = useState(false)
  const [busy, setBusy] = useState(false)
  const reuseSupported = useReuseConversationSupported()
  const [panelRatio, setPanelRatio] = useState(DEFAULT_SIDE_PANEL_RATIO)
  const [childRatio, setChildRatio] = useState(DEFAULT_SIDE_PANEL_RATIO)
  const { hasPanel, wire, hint } = useConversationPanel(conversation)
  if (!conversation) return null
  // The agent starts with the next message and goes when idle: no continue or stop to press.
  const state = conversationState(conversation)
  const archived = conversation.archivedAt != null
  const free = canReuseConversation(conversation)
  const showFork = forkSupported && free
  const showReuse = reuseSupported && free
  const editable = !archived && !conversation.nodeOffline && !conversation.deletion
  const action = async (run: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await run() } finally { setBusy(false) }
  }
  const rename = (title: string) => void action(() => renameConversation(id, title))
  const inspecting = inspectorOpen && (!pane || pane.active)
  return <section
    className="detail terminal-view conversation-view"
    aria-label={pane ? t('ConversationView.pane', { value1: pane.index + 1, value2: conversation.title }) : t('ConversationView.conversation', { value1: conversation.title })}
    data-split-pane={pane ? pane.index + 1 : undefined}
    data-pane-active={pane ? pane.active : undefined}
    // Working anywhere in a column brings it to the front, the click or key going on as it was.
    onPointerDownCapture={pane && !pane.active ? pane.focus : undefined}
    onFocusCapture={pane && !pane.active ? pane.focus : undefined}
  >
    <header className="detail-header conversation-header">
      {pane && <button type="button" className="pane-chip" data-active={pane.active} aria-label={t('ConversationView.pane_729', { value1: pane.index + 1, value2: pane.active ? t('ConversationView.active') : '', PRIMARY_KEY_LABEL: PRIMARY_KEY_LABEL, value4: pane.index + 1 })} data-tooltip={`${PRIMARY_KEY_LABEL}${pane.index + 1}`} onClick={pane.focus}>{pane.index + 1}</button>}
      <ConversationStatus conversation={conversation} />
      <div className="header-meta">
        {renaming
          ? <TitleEditor title={conversation.title} label={t('ConversationList.conversationTitle')} onSave={rename} onDone={() => setRenaming(false)} />
          : <button type="button" className="terminal-view-title conversation-title" title={t('ConversationView.clickToRename', { value1: conversation.title })} disabled={busy} onClick={() => setRenaming(true)}>{conversation.title}</button>}
        <span className="muted">{agentLabel(conversation.agent)}</span>
        {conversation.nodeId && conversation.nodeId !== 'local' && <span className="node-badge" data-testid="conversation-node">{nodeLabel}</span>}
        <RouteBadge conversation={conversation} />
        <span className="muted" title={conversation.projectPaths.join('\n') || conversation.workspacePath}>{primaryProjectName(conversation.projectPaths)}</span>
        {!conversation.nodeId && <BranchStatus target={{ kind: 'conversation', id }} updatedAt={conversation.updatedAt} />}
        <span className={state.failed ? 'conversation-exit-failed' : 'muted'} title={state.detail ?? undefined}>{state.label}</span>
        {archived && <span className="archived-tag">{t('ConversationList.archived')}</span>}
        {conversation.parentConversationId && <button type="button" className="link-button" onClick={() => selectConversation(conversation.parentConversationId ?? null)}>{t('AgentProfiles.parent')}</button>}
        {conversation.profile && <span className="muted">{conversation.profile.name}</span>}
        {conversation.forkedFromId && <ForkOrigin id={conversation.forkedFromId} />}
        {handoffOrigin && <HandoffOrigin id={handoffOrigin} />}
        {conversation.origin && <LineOriginBadge origin={conversation.origin} />}
        {conversation.source && <span className="muted conversation-origin">{tr('ConversationView.investigate', { value1: conversation.source.name, value2: <SourceLink source={conversation.source} /> })}</span>}
      </div>
      <div className="toolbar">
        {bridge && free && <>
          <LinePeerMenu key={id} conversation={conversation} disabled={busy || !editable} />
          <button type="button" className="button line-header-action" disabled={busy || !editable}
            title={t('LineBridge.reviewHint')} onClick={() => beginHandoff(conversation, undefined, t('LineBridge.reviewNote'))}>Review</button>
        </>}
        {!pane && firstChild && <button type="button" className="button line-header-action line-children-toggle" data-testid="line-children-toggle"
          aria-pressed={Boolean(activeChild)} onClick={() => setSelectedChild(id, activeChild ? null : firstChild.id)}>
          {t('LineChildren.toggle', { count: children.length })}
          {childStatus !== 'idle' && <LineStatusMark status={childStatus} />}
        </button>}
        {(showFork || showReuse || hasPanel) && <span className="toolbar-separator" aria-hidden="true" />}
        {showFork && <button type="button" className="tool-button" aria-label="Fork" title={t('LineBridge.forkHint')}
          disabled={busy || conversation.nodeOffline || Boolean(conversation.deletion) || !forkPoint}
          onClick={() => { if (forkPoint) void action(() => forkConversation(id, forkPoint)) }}><ForkIcon /></button>}
        {showReuse && <button type="button" className="tool-button" aria-label={t('ConversationActions.newWithSameConfiguration')} data-tooltip={t('ConversationView.startABlankConversationWithTheCurrentConfiguration')} disabled={busy} onClick={() => void action(() => newConversationFrom(conversation))}><CopyIcon /></button>}
        {hasPanel && (
          <button
            type="button"
            className="tool-button"
            aria-label={t('ConversationView.inspector')}
            aria-pressed={inspecting}
            data-tooltip={inspecting ? t('ConversationView.collapseInspector') : hint}
            onClick={() => setConversationInspectorOpen(!inspecting)}
          >
            <InspectorIcon />
          </button>
        )}
        <span className="toolbar-separator" aria-hidden="true" />
        {pane
          ? <button type="button" className="tool-button" aria-label={t('ConversationView.closeThisPane')} data-tooltip={t('ConversationView.closeThisPane')} onClick={pane.onClose}><CloseIcon /></button>
          : <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} onClick={onClose ?? (() => closeConversationTab(id))}><CloseIcon /></button>}
      </div>
    </header>
    {conversation.nodeOffline && <div className="node-conversation-offline" role="status">{t('Nodes.offlineHistory')}</div>}
    <div className="terminal-body">
      <ConversationChat conversation={conversation} autoShowPlan={!activeChild} onHandoff={conversation.workflowManaged || conversation.discussionId || conversation.parentConversationId ? undefined : openHandoff} />
      {activeChild && <LineChildPanel parent={conversation} children={children} activeChild={activeChild}
        ratio={childRatio} onRatioChange={setChildRatio} />}
      {!pane && hasPanel && inspectorOpen && <ConversationInspector conversation={conversation} widthRatio={panelRatio} onWidthRatioChange={setPanelRatio} wire={wire} />}
    </div>
  </section>
}
