import { useCallback, useMemo, useState } from 'react'
import type { Conversation } from '@conclave/protocol'
import { revealChatEdit, setSelectedChild, useCore } from '../core-store'
import { conversationState } from '../conversation-state'
import { t } from '../i18n'
import { locateInspectorFile, type ChatEdit, type InspectorFile } from '../inspector-file'
import { agentLabel } from '../labels'
import { lineDisplayStatus } from '../line-status'
import { useNodeLabel } from '../workspace-nodes'
import { stopConversation } from './ConversationActions'
import { ConversationChat } from './ConversationChat'
import { ConversationInspector } from './ConversationInspector'
import { conversationSurface } from './chat-surface'
import { AgentIcon, CloseIcon, InspectorIcon } from './icons'
import type { InspectorTab } from './Inspector'
import { LineOriginBadge } from './LineOriginBadge'
import { LineStatusMark } from './LineStatusMark'
import { PanelSeparator } from './PanelSeparator'
import { primaryProjectName } from './ProjectPicker'
import './line-controls.css'

function ChildNode({ nodeId }: { nodeId?: string }) {
  const label = useNodeLabel(nodeId)
  return nodeId && nodeId !== 'local' ? <span className="node-badge line-truncate" title={label}>{label}</span> : null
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
      {status === 'running' && <button type="button" className="button ghost" onClick={() => void stopConversation(child.id)}>{t('LineMonitor.stop')}</button>}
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

export function LineChildPanel({ parent, children, activeChild, ratio, onRatioChange }: {
  parent: Conversation
  children: readonly Conversation[]
  activeChild: Conversation
  ratio: number
  onRatioChange: (ratio: number) => void
}) {
  const unseen = useCore(s => s.unseen)
  return <>
    <PanelSeparator panelName={t('LineChildren.title')} ratio={ratio} onRatioChange={onRatioChange} />
    <aside className="line-child-panel" data-child-panel={activeChild.id} aria-label={t('LineChildren.title')}
      style={{ flexBasis: `calc((100% - var(--side-panel-separator-size)) * ${ratio})` }}>
      {children.length > 1 && <nav className="line-child-selector" aria-label={t('LineChildren.title')}>
        {children.map(child => <button type="button" className="button ghost line-child-select" key={child.id}
          data-child-line={child.id} aria-current={child.id === activeChild.id || undefined} onClick={() => setSelectedChild(parent.id, child.id)}>
          <AgentIcon agent={child.agent} />
          <span className="line-truncate line-child-name" title={child.title}>{child.title}</span>
          {child.projectPaths[0] !== parent.projectPaths[0] && <span className="line-truncate muted" title={child.projectPaths[0]}>{primaryProjectName(child.projectPaths)}</span>}
          <ChildNode nodeId={child.nodeId} />
          <LineStatusMark status={lineDisplayStatus(child, Boolean(unseen[child.id]))} />
        </button>)}
      </nav>}
      <ChildTranscript key={activeChild.id} child={activeChild} onClose={() => setSelectedChild(parent.id, null)} />
    </aside>
  </>
}
