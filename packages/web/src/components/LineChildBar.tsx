import { spaceIdOf } from '@conclave/protocol'
import { lineDisplayStatus, lineNodeLabel } from '../conversation-history'
import { selectConversation, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { AgentIcon } from './icons'
import { LineStatusMark } from './LineStatusMark'
import './line-controls.css'

export function LineChildBar({ parentId }: { parentId: string }) {
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const unseen = useCore(s => s.unseen)
  const nodes = useCore(s => s.nodes)
  const children = Object.values(conversations).filter(c => c.id !== parentId && c.origin?.source === 'conclave://line' && c.origin.externalId === parentId
    && spaceIdOf(c) === space.id && !c.workflowManaged && c.archivedAt == null && c.deletion?.state !== 'running')
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  if (!children.length) return null
  return (
    <nav className="line-child-bar" aria-label={t('LineChildBar.title')}>
      <span>{t('LineChildBar.title')}</span>
      <div className="line-child-pills">
        {children.map(child => {
          const node = child.nodeId && child.nodeId !== 'local' ? lineNodeLabel(child.nodeId, nodes) : null
          return (
            <button type="button" className="button ghost line-child-pill" key={child.id} data-child-line={child.id} title={child.title} onClick={() => selectConversation(child.id)}>
              <AgentIcon agent={child.agent} />
              <span className="line-truncate">{child.title}</span>
              {node && <span className="node-badge line-truncate" title={node}>{node}</span>}
              <LineStatusMark status={lineDisplayStatus(child, Boolean(unseen[child.id]))} />
            </button>
          )
        })}
      </div>
    </nav>
  )
}
