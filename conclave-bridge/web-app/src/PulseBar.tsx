import { useState, type MouseEvent } from 'react'
import { host } from './host'
import { approvalDecisions, decisionLabels, eventPreview } from './inbox-event'
import { Icon } from './Icons'
import { IconButton } from './Navigation'
import type { InboxEvent, Task, UI } from './workbench'

const kinds: Record<string, string> = {
  needs_approval: '待审批',
  needs_question: '等待回答',
  unblocked: '等待 Gate',
  run_failed: '运行失败',
  autopilot_disabled: '自动任务停用',
}
export function PulseBar({
  events,
  tasks,
  ui,
  handled,
  openInbox,
}: {
  events: InboxEvent[]
  tasks: Task[]
  ui: UI
  handled: (id: string) => void
  openInbox: (id?: string) => void
}) {
  const pending = events.filter((e) => e.state === 'inbox' && Object.hasOwn(kinds, e.kind))
  const [selected, select] = useState('')
  const [busy, setBusy] = useState('')
  const index = Math.max(
    0,
    pending.findIndex((e) => e.id === selected),
  )
  const event = pending[index]
  if (!event) return null
  const availableDecisions = event.kind === 'needs_approval' ? approvalDecisions(event) : []
  function follow(e: MouseEvent<HTMLAnchorElement>, id?: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    openInbox(id)
  }
  const task = tasks.find((t) => t.id === event.task_id)
  const preview = eventPreview(event)
  const move = (delta: number) => select(pending[(index + delta + pending.length) % pending.length].id)
  const act = (path: string, body: unknown = {}) => {
    setBusy(event.id)
    ui.act(async () => {
      try {
        await host.request(path, body)
        handled(event.id)
      } finally {
        setBusy('')
      }
    })
  }
  return (
    <section className="pulse-bar" aria-label="待处理提醒" data-event-id={event.id}>
      <div className="pulse-position">
        <strong>
          {kinds[event.kind]} {index + 1}/{pending.length}
        </strong>
        {pending.length > 1 && (
          <>
            <IconButton name="previous" label="上一条提醒" onClick={() => move(-1)} />
            <IconButton name="next" label="下一条提醒" onClick={() => move(1)} />
          </>
        )}
      </div>
      <div className="pulse-message">
        <b title={task?.title ?? event.title}>{task?.title ?? event.title}</b>
        {preview && <code title={preview}>{preview}</code>}
      </div>
      <div className="pulse-actions">
        {event.kind === 'needs_approval' &&
          (['allow', 'allowForSession', 'deny'] as const).map((d) => (
            <button
              key={d}
              data-decision={d}
              disabled={Boolean(busy) || !availableDecisions.includes(d)}
              title={availableDecisions.includes(d) ? undefined : '此请求不支持该操作'}
              onClick={() => act('inbox/' + event.id + '/respond', { decision: d })}
            >
              {decisionLabels[d]}
            </button>
          ))}
        {event.kind === 'unblocked' && event.task_id && (
          <button
            data-decision="allow"
            disabled={Boolean(busy)}
            onClick={() => act('tasks/' + event.task_id + '/release')}
          >
            Gate 放行
          </button>
        )}
        {event.kind === 'run_failed' && (
          <button
            data-decision="allow"
            disabled={Boolean(busy)}
            onClick={() => act('inbox/' + event.id + '/retry')}
          >
            重试
          </button>
        )}
        {['needs_question', 'autopilot_disabled'].includes(event.kind) && (
          <a className="pulse-handle" href={'#inbox/' + event.id} onClick={(e) => follow(e, event.id)}>
            前往处理
          </a>
        )}
        <a className="pulse-all" href="#inbox" onClick={(e) => follow(e)}>
          查看全部 {pending.length} 条<Icon name="arrow-right" size={13} />
        </a>
      </div>
    </section>
  )
}
