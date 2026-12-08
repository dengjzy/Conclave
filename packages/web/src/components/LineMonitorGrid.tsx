import { useEffect, useId, useState } from 'react'
import { type Conversation } from '@conclave/protocol'
import { conversationHistory, lineDisplayStatus, lineNodeLabel, STATUS_BUCKETS, statusBucket } from '../conversation-history'
import { conversationState, timeAgo } from '../conversation-state'
import { openConversationDraft, selectConversation, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { doingText } from '../work-activity'
import { filterConversationsForSpace } from '../workbench-filter'
import { stopConversation } from './ConversationActions'
import { AgentIcon, PlusIcon, StopIcon } from './icons'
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

function MonitorCard({ conversation, unseen, now }: { conversation: Conversation; unseen: boolean; now: number }) {
  const { id, title, agent, nodeId, projectPaths, updatedAt } = conversation
  const node = useCore(s => nodeId && nodeId !== 'local' ? lineNodeLabel(nodeId, s.nodes) : null)
  const status = lineDisplayStatus(conversation, unseen)
  const statusText = t(`LineStatus.${status}`)
  const activity = (status === 'awaiting' ? conversation.chat?.request?.title : status === 'running' ? doingText(conversation.chat?.doing) : null)
    || conversationState(conversation).label
  const open = () => selectConversation(id)
  return (
    <article className="line-monitor-card" data-line-card={id} data-status={status} onClick={open}>
      <div className="line-monitor-card-top">
        <AgentIcon agent={agent} />
        <h3 className="line-truncate" title={title}>{title}</h3>
        {node && <span className="node-badge line-truncate" title={node}>{node}</span>}
      </div>
      <p className="line-monitor-activity line-truncate" title={activity}>{activity}</p>
      <div className="line-monitor-meta">
        <span className="line-monitor-status"><LineStatusMark status={status} animated /> {statusText}</span>
        <span className="line-monitor-project line-truncate" title={projectPaths.join('\n')}>{primaryProjectName(projectPaths)}</span>
        <time dateTime={new Date(updatedAt).toISOString()}>{timeAgo(updatedAt, now)}</time>
      </div>
      <div className="line-monitor-actions">
        {status === 'awaiting' && <span className="line-needs-input">{t('LineMonitor.needsInput')}</span>}
        {status === 'running' && <button type="button" className="button ghost" onClick={event => { event.stopPropagation(); void stopConversation(id) }}><StopIcon />{t('LineMonitor.stop')}</button>}
        <button type="button" className="button ghost line-monitor-open" aria-label={`${t('LineMonitor.open')}: ${title}`} onClick={event => { event.stopPropagation(); open() }}>{t('LineMonitor.open')}</button>
      </div>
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
  const cards = conversationHistory(filterConversationsForSpace(conversations, space.id))
    .flatMap(({ value }) => {
      if (value.archivedAt != null) return []
      const bucket = statusBucket(value, Boolean(unseen[value.id]))
      return filter === 'all' || bucket !== 'idle' ? [{ value, rank: STATUS_BUCKETS.indexOf(bucket) }] : []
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
        <button type="button" className="button" onClick={() => openConversationDraft()}><PlusIcon />{t('ConversationDraft.newConversation')}</button>
      </header>
      {cards.length ? <div className="line-monitor-grid">
        {cards.map(({ value }) => <MonitorCard key={value.id} conversation={value} unseen={Boolean(unseen[value.id])} now={now} />)}
      </div> : <p className="line-monitor-empty">{t('LineList.noMatches')}</p>}
    </section>
  )
}
