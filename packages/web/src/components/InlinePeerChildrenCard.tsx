import { useState } from 'react'
import type { Conversation } from '@conclave/protocol'
import { setSelectedChild, useCore } from '../core-store'
import { conversationState } from '../conversation-state'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { lineDisplayStatus } from '../line-status'
import { peerChildCounts } from '../peer-child-lines'
import { useNodeLabel } from '../workspace-nodes'
import { stopConversation } from './ConversationActions'
import { AgentIcon, ChevronDownIcon, ChevronRightIcon } from './icons'
import { LineStatusMark } from './LineStatusMark'
import { primaryProjectName } from './ProjectPicker'

// What the card says at a glance: only the counts that are not zero, in plain words.
function summary(counts: ReturnType<typeof peerChildCounts>): string[] {
  const done = counts.total - counts.running - counts.awaiting - counts.unread
  return [
    counts.running > 0 ? t('LineChildren.summaryRunning', { count: counts.running }) : null,
    counts.awaiting > 0 ? t('LineChildren.summaryAwaiting', { count: counts.awaiting }) : null,
    counts.unread > 0 ? t('LineChildren.summaryUnread', { count: counts.unread }) : null,
    done > 0 ? t('LineChildren.summaryDone', { count: done }) : null
  ].filter((part): part is string => part !== null)
}

// One delegated Line: which Line it is, what it runs on, and where it stands. Opening it shows its
// chat beside the parent's; a running child can be stopped without leaving this row.
function InlinePeerChildRow({ parent, child, active }: { parent: Conversation; child: Conversation; active: boolean }) {
  const unseen = useCore((state) => Boolean(state.unseen[child.id]))
  const nodeLabel = useNodeLabel(child.nodeId)
  const status = lineDisplayStatus(child, unseen)
  const state = conversationState(child)
  const elsewhere = child.projectPaths[0] && child.projectPaths[0] !== parent.projectPaths[0]
  return (
    <div className="chat-peer-child-row" data-inline-child={child.id} data-active={active || undefined}>
      <button type="button" className="chat-peer-child-open" aria-current={active ? 'true' : undefined}
        onClick={() => setSelectedChild(parent.id, child.id)}>
        <LineStatusMark status={status} />
        <span className="chat-peer-child-agent">
          <AgentIcon agent={child.agent} />
          <span className="chat-peer-child-agent-name">{agentLabel(child.agent)}</span>
        </span>
        <span className="chat-peer-child-title line-truncate" title={child.title}>{child.title}</span>
        {child.nodeId && child.nodeId !== 'local' && <span className="node-badge line-truncate" title={nodeLabel}>{nodeLabel}</span>}
        {elsewhere && <span className="muted line-truncate" title={child.projectPaths[0]}>{primaryProjectName(child.projectPaths)}</span>}
        <span className="chat-peer-child-state line-truncate">{status === 'unread' ? t('LineStatus.unread') : state.label}</span>
        <span className="chat-peer-child-view">{t('LineChildren.view')}</span>
      </button>
      {status === 'running' && (
        <button type="button" className="button ghost chat-peer-child-stop" onClick={() => void stopConversation(child.id)}>{t('LineChildren.stop')}</button>
      )}
    </div>
  )
}

// The child Lines a turn of this conversation started, in the chat where they were asked for. The
// card opens by itself while they work or wait on the user, and stays a row once there are many.
export function InlinePeerChildrenCard({ parent, children }: { parent: Conversation; children: readonly Conversation[] }) {
  const unseen = useCore((state) => state.unseen)
  const activeId = useCore((state) => state.selectedChildByParent[parent.id] ?? null)
  const counts = peerChildCounts(children, unseen)
  const [open, setOpen] = useState(children.length <= 6 || counts.running > 0 || counts.awaiting > 0)
  const parts = summary(counts)
  return (
    <div className="chat-peer-children" data-testid="inline-peer-children">
      <button type="button" className="chat-peer-children-header" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chat-peer-children-chevron" aria-hidden="true">{open ? <ChevronDownIcon /> : <ChevronRightIcon />}</span>
        <span className="chat-peer-children-title">{t('LineChildren.inlineTitle', { count: children.length })}</span>
        {parts.length > 0 && <span className="chat-peer-children-summary">{parts.join(' · ')}</span>}
        <span className="chat-peer-children-toggle">{open ? t('LineChildren.collapse') : t('LineChildren.expand')}</span>
      </button>
      {open && (
        <div className="chat-peer-children-list">
          {children.map((child) => <InlinePeerChildRow key={child.id} parent={parent} child={child} active={child.id === activeId} />)}
        </div>
      )}
    </div>
  )
}
