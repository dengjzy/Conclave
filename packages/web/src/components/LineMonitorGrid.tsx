import { useEffect, useId, useState, type MouseEvent } from 'react'
import { type Conversation } from '@conclave/protocol'
import { conversationHistory, lineDisplayStatus, lineNodeLabel, STATUS_BUCKETS, type LineDisplayStatus } from '../conversation-history'
import { conversationState, timeAgo } from '../conversation-state'
import { aggregateLineStatus, aggregateStatusBucket, peerChildrenOf } from '../peer-child-lines'
import { openEmbeddedChild, selectConversation, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { doingText } from '../work-activity'
import { filterConversationsForSpace } from '../workbench-filter'
import { stopConversation } from './ConversationActions'
import { AgentIcon, StopIcon } from './icons'
import { LineStatusMark } from './LineStatusMark'
import { primaryProjectName } from './ProjectPicker'
import { Segmented } from './SettingsControls'
import './line-controls.css'

type MonitorFilter = 'all' | 'active'

export function useLineMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function lineActivity(line: Conversation, status: LineDisplayStatus) {
  return (status === 'awaiting' ? line.chat?.request?.title : status === 'running' ? doingText(line.chat?.doing) : null)
    || conversationState(line).label
}

function MonitorChild({ child, parent }: { child: Conversation; parent: Conversation }) {
  const unseen = useCore(s => Boolean(s.unseen[child.id]))
  const node = useCore(s => child.nodeId && child.nodeId !== 'local' ? lineNodeLabel(child.nodeId, s.nodes) : null)
  const status = lineDisplayStatus(child, unseen)
  const activity = lineActivity(child, status)
  const open = (event: MouseEvent) => { event.stopPropagation(); openEmbeddedChild(parent.id, child.id) }
  return <li className="line-monitor-child" data-child-card={child.id} data-status={status} onClick={open}>
    <div className="line-monitor-child-info">
      <div className="line-monitor-child-title">
        <AgentIcon agent={child.agent} />
        <span className="line-truncate" title={child.title}>{child.title}</span>
        {node && <span className="node-badge line-truncate" title={node}>{node}</span>}
      </div>
      <div className="line-monitor-child-meta">
        <LineStatusMark status={status} animated />
        <span className="line-truncate" title={activity}>{activity}</span>
        {child.projectPaths[0] !== parent.projectPaths[0] && <span className="line-truncate" title={child.projectPaths[0]}>{primaryProjectName(child.projectPaths)}</span>}
      </div>
    </div>
    {status === 'running' && <button type="button" className="button ghost" onClick={event => { event.stopPropagation(); void stopConversation(child.id) }}>{t('LineMonitor.stop')}</button>}
    <button type="button" className="button ghost" aria-label={`${t('LineChildren.view')}: ${child.title}`} onClick={open}>{t('LineChildren.view')}</button>
  </li>
}

function MonitorCard({ conversation, children, status, unseen, now }: {
  conversation: Conversation; children: readonly Conversation[]; status: LineDisplayStatus; unseen: boolean; now: number
}) {
  const { id, title, agent, nodeId, projectPaths, updatedAt } = conversation
  const node = useCore(s => nodeId && nodeId !== 'local' ? lineNodeLabel(nodeId, s.nodes) : null)
  const ownStatus = lineDisplayStatus(conversation, unseen)
  const activity = lineActivity(conversation, ownStatus)
  const open = () => selectConversation(id)
  return (
    <article className="line-monitor-card" data-line-card={id} data-status={status} onClick={open}>
      <div className="line-monitor-card-top">
        <AgentIcon agent={agent} />
        <h3 className="line-truncate" title={title}>{title}</h3>
        {node && <span className="node-badge line-truncate" title={node}>{node}</span>}
      </div>
      {(ownStatus === status || ownStatus !== 'idle') && <p className="line-monitor-activity line-truncate" title={activity}>{activity}</p>}
      <div className="line-monitor-meta">
        <span className="line-monitor-status"><LineStatusMark status={status} animated /> {t(`LineStatus.${status}`)}</span>
        <span className="line-monitor-project line-truncate" title={projectPaths.join('\n')}>{primaryProjectName(projectPaths)}</span>
        <time dateTime={new Date(updatedAt).toISOString()}>{timeAgo(updatedAt, now)}</time>
      </div>
      <div className="line-monitor-actions">
        {ownStatus === 'awaiting' && <span className="line-needs-input">{t('LineMonitor.needsInput')}</span>}
        {ownStatus === 'running' && <button type="button" className="button ghost" onClick={event => { event.stopPropagation(); void stopConversation(id) }}><StopIcon />{t('LineMonitor.stop')}</button>}
        <button type="button" className="button ghost line-monitor-open" aria-label={`${t('LineMonitor.open')}: ${title}`} onClick={event => { event.stopPropagation(); open() }}>{t('LineMonitor.open')}</button>
      </div>
      {children.length > 0 && <ul className="line-monitor-children" aria-label={t('LineChildren.title')}>
        {children.map(child => <MonitorChild key={child.id} child={child} parent={conversation} />)}
      </ul>}
    </article>
  )
}

export function LineMonitorGrid() {
  const titleId = useId()
  const filterId = useId()
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const unseen = useCore(s => s.unseen)
  const [filter, setFilter] = useState<MonitorFilter>('all')
  const now = useLineMinute()
  const spaceConversations = filterConversationsForSpace(conversations, space.id)
  const cards = conversationHistory(spaceConversations)
    .flatMap(({ value }) => {
      if (value.archivedAt != null) return []
      const children = peerChildrenOf(value.id, spaceConversations)
      const bucket = aggregateStatusBucket(value, children, unseen)
      if (filter === 'active' && bucket === 'idle') return []
      return [{ value, children, status: aggregateLineStatus(value, children, unseen), rank: STATUS_BUCKETS.indexOf(bucket) }]
    })
    .sort((a, b) => a.rank - b.rank || b.value.updatedAt - a.value.updatedAt || a.value.id.localeCompare(b.value.id))
  return (
    <section className="line-monitor" aria-labelledby={titleId}>
      <header className="line-monitor-header">
        <h2 id={titleId}>{t('LineMonitor.title')}</h2>
        <span id={filterId} className="visually-hidden">{t('LineMonitor.filter')}</span>
        <Segmented labelId={filterId} value={filter} onChange={setFilter} options={[
          { value: 'all', label: t('LineList.all') }, { value: 'active', label: t('LineMonitor.active') }
        ]} />
      </header>
      {cards.length ? <div className="line-monitor-grid">
        {cards.map(({ value, children, status }) => <MonitorCard key={value.id} conversation={value} children={children} status={status} unseen={Boolean(unseen[value.id])} now={now} />)}
      </div> : <p className="line-monitor-empty">{t('LineList.noMatches')}</p>}
    </section>
  )
}
