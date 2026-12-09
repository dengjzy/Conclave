import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Conversation } from '@conclave/protocol'
import { revealChatEdit, setSelectedChild, useCore } from '../core-store'
import type { ChatBlock } from '../chat-state'
import { conversationState } from '../conversation-state'
import { t } from '../i18n'
import { locateInspectorFile, type ChatEdit, type InspectorFile } from '../inspector-file'
import { agentLabel } from '../labels'
import { lineDisplayStatus } from '../line-status'
import { orderPeerChildrenLikeChat } from '../peer-child-turns'
import { useNodeLabel } from '../workspace-nodes'
import { stopConversation } from './ConversationActions'
import { ConversationChat } from './ConversationChat'
import { ConversationInspector } from './ConversationInspector'
import { conversationSurface } from './chat-surface'
import { AgentIcon, CloseIcon, InspectorIcon } from './icons'
import type { InspectorTab } from './Inspector'
import { LineOriginBadge } from './LineOriginBadge'
import { PanelSeparator } from './PanelSeparator'
import { primaryProjectName } from './ProjectPicker'
import './line-controls.css'

function ChildNode({ nodeId }: { nodeId?: string }) {
  const label = useNodeLabel(nodeId)
  return nodeId && nodeId !== 'local' ? <span className="node-badge line-truncate" title={label}>{label}</span> : null
}

type RailAnchor = { childId: string; center: number; top: number }

function ChildRailItem({ parentId, child, active, anchor, tooltipId, onPreview, onDismiss }: {
  parentId: string
  child: Conversation
  active: boolean
  anchor: RailAnchor | null
  tooltipId: string
  onPreview: (anchor: RailAnchor) => void
  onDismiss: () => void
}) {
  const unseen = useCore(s => Boolean(s.unseen[child.id]))
  const nodeLabel = useNodeLabel(child.nodeId)
  const status = lineDisplayStatus(child, unseen)
  const preview = (event: { currentTarget: HTMLButtonElement }) => {
    const { left, width, bottom } = event.currentTarget.getBoundingClientRect()
    onPreview({ childId: child.id, center: left + width / 2, top: bottom + 6 })
  }
  const nodeBadge = child.nodeId && child.nodeId !== 'local' ? ` · ${nodeLabel}` : ''
  const projectBadge = child.projectPaths.length ? ` · ${primaryProjectName(child.projectPaths)}` : ''
  const tooltip = anchor && typeof document !== 'undefined' ? createPortal(
    <div id={tooltipId} className="line-child-rail-tooltip" role="tooltip" data-testid="line-child-rail-tooltip"
      style={{ top: anchor.top, transform: `translateX(clamp(var(--space-2), calc(${anchor.center}px - 50%), calc(100vw - var(--space-2) - 100%)))` }}>
      <strong>{child.title}</strong>
      <span>{`${agentLabel(child.agent)}${nodeBadge}${projectBadge} · ${t(`LineStatus.${status}`)}`}</span>
    </div>, document.body
  ) : null
  return <>
    <button type="button" className="line-child-rail-item" data-child-line={child.id}
      aria-current={active ? 'true' : undefined} aria-label={`${agentLabel(child.agent)} · ${child.title}`}
      aria-describedby={tooltip ? tooltipId : undefined}
      onMouseEnter={preview} onMouseLeave={onDismiss} onFocus={preview} onBlur={onDismiss}
      onClick={() => { onDismiss(); setSelectedChild(parentId, child.id) }}>
      <AgentIcon agent={child.agent} />
      {status !== 'idle' && <span className="line-child-rail-dot" data-status={status} aria-hidden="true" />}
    </button>
    {tooltip}
  </>
}

function ChildRail({ parentId, blocks, children, activeId }: {
  parentId: string; blocks: readonly ChatBlock[]; children: readonly Conversation[]; activeId: string
}) {
  const ordered = useMemo(() => orderPeerChildrenLikeChat(blocks, children), [blocks, children])
  const [anchor, setAnchor] = useState<RailAnchor | null>(null)
  const tooltipId = useId()
  const dismiss = useCallback(() => setAnchor(null), [])
  const open = anchor !== null
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, dismiss])
  return <nav className="line-child-rail" data-testid="line-child-rail" aria-label={t('LineChildren.switch')} onScroll={dismiss}>
    {ordered.map(child => <ChildRailItem key={child.id} parentId={parentId} child={child} active={child.id === activeId}
      anchor={anchor?.childId === child.id ? anchor : null} tooltipId={tooltipId} onPreview={setAnchor} onDismiss={dismiss} />)}
  </nav>
}

function ChildTranscript({ child, onClose }: { child: Conversation; onClose: () => void }) {
  const unseen = useCore(s => Boolean(s.unseen[child.id]))
  const bridge = useCore(s => s.rpc?.features.includes('line-bridge'))
  const inspectable = !child.nodeId || child.nodeId === 'local' || bridge
  const [tab, setTab] = useState<InspectorTab | null>(null)
  const [plan, setPlan] = useState<string | null>(null)
  const [file, setFile] = useState<InspectorFile | null>(null)
  const showFile = useCallback((project: string, file: string, edit: ChatEdit | null = null) => {
    setFile(current => ({ kind: 'conversation', id: child.id, project, file, edit, revision: (current?.revision ?? 0) + 1 }))
    setTab('changes')
  }, [child.id])
  const showPlan = useCallback((key: string | null) => { setPlan(key); setTab('plan') }, [])
  const surface = useMemo(() => ({
    ...conversationSurface(child), showPlan,
    showChanges: () => { setFile(null); setTab('changes') },
    showFileChange: (path: string, edit: ChatEdit) => {
      const found = locateInspectorFile(path, child.workspacePath, child.projectPaths.map(folder => ({ project: folder, folder })))
      if (found) showFile(found.project, found.file, edit)
    }
  }), [child, showFile, showPlan])
  const status = lineDisplayStatus(child, unseen)
  const state = conversationState(child)
  return <>
    <header className="line-child-header">
      <AgentIcon agent={child.agent} />
      <div className="line-child-heading">
        <h3 className="line-truncate" title={child.title}>{child.title}</h3>
        <div className="line-child-meta muted">
          <span>{agentLabel(child.agent)}</span>
          <ChildNode nodeId={child.nodeId} />
          <span className="line-truncate" title={child.projectPaths[0]}>{primaryProjectName(child.projectPaths)}</span>
          <span className="line-truncate" title={state.detail ?? undefined}>{state.label}</span>
          {child.origin && <LineOriginBadge origin={child.origin} />}
        </div>
      </div>
      {status === 'running' && <button type="button" className="button ghost" onClick={() => void stopConversation(child.id)}>{t('LineChildren.stop')}</button>}
      {inspectable && !tab && <button type="button" className="tool-button" aria-label={t('ConversationView.inspector')} onClick={() => setTab('changes')}><InspectorIcon /></button>}
      <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} onClick={onClose}><CloseIcon /></button>
    </header>
    <div className="line-child-transcript" hidden={tab !== null}>
      <ConversationChat conversation={child} surface={surface} autoShowPlan={false} />
    </div>
    {tab && <ConversationInspector conversation={child} embedded={{
      tab, plan, file, onTab: setTab, onPlan: showPlan, onFile: showFile, onBack: () => setFile(null),
      onClose: () => setTab(null), onRevealEdit: edit => { setTab(null); revealChatEdit(edit) }
    }} />}
  </>
}

export function LineChildPanel({ parent, blocks, children, activeChild, ratio, onRatioChange }: {
  parent: Conversation
  blocks: readonly ChatBlock[]
  children: readonly Conversation[]
  activeChild: Conversation
  ratio: number
  onRatioChange: (ratio: number) => void
}) {
  return <>
    <PanelSeparator panelName={t('LineChildren.title')} ratio={ratio} onRatioChange={onRatioChange} />
    <aside className="line-child-panel" data-child-panel={activeChild.id} aria-label={t('LineChildren.title')}
      style={{ flexBasis: `calc((100% - var(--side-panel-separator-size)) * ${ratio})` }}>
      {children.length > 1 && <ChildRail parentId={parent.id} blocks={blocks} children={children} activeId={activeChild.id} />}
      <div className="line-child-main">
        <ChildTranscript key={activeChild.id} child={activeChild} onClose={() => setSelectedChild(parent.id, null)} />
      </div>
    </aside>
  </>
}
