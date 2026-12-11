import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icons'
import { host } from './host'
import {
  approvalDecisions,
  approvalDescription,
  decisionLabels,
  eventNames,
  eventPreview,
  eventQuestions,
} from './inbox-event'
import { nextSelection, type InboxEvent, type InboxView, type Task, type UI } from './workbench'
import './inbox.css'

const views = ['inbox', 'snoozed', 'archived'] as const
const viewNames = { inbox: 'Inbox', snoozed: 'Snoozed', archived: 'Archived' }
const clockTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })

function DecisionPanel({ event, ui }: { event: InboxEvent; ui: UI }) {
  const [busy, setBusy] = useState(false)
  const api = 'inbox/' + event.id
  const preview = eventPreview(event)
  const send = (path: string, body: unknown) =>
    ui.act(async () => {
      setBusy(true)
      try {
        await host.request(path, body)
      } finally {
        setBusy(false)
      }
    })
  const pending = event.state === 'inbox'
  if (event.kind === 'needs_question' && pending) {
    const questions = eventQuestions(event)
    return (
      <form
        className="event-decision"
        onSubmit={(e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          send(api + '/respond', {
            decision: 'allow',
            answers: Object.fromEntries(questions.map((q) => [q.id, fields.getAll(q.id)])),
          })
        }}
      >
        {questions.map((q) => (
          <fieldset key={q.id} disabled={busy}>
            <legend>{q.question || q.text || event.title}</legend>
            {q.options?.length ? (
              q.options.map((o) => (
                <label className="question-option" key={o.id || o.label}>
                  <input
                    type={q.multiSelect ? 'checkbox' : 'radio'}
                    required={!q.multiSelect}
                    name={q.id}
                    value={o.id || o.label}
                  />
                  <span>
                    {o.label}
                    {o.description && <small>{o.description}</small>}
                  </span>
                </label>
              ))
            ) : (
              <input aria-label={q.question || q.text || event.title} name={q.id} required />
            )}
          </fieldset>
        ))}
        <button className="primary" disabled={busy || !questions.length}>
          提交回答
        </button>
      </form>
    )
  }
  if (event.kind === 'needs_approval') {
    const description = approvalDescription(event)
    return (
      <section className="event-decision">
        <h3>审批请求</h3>
        {description && description !== preview && <p>{description}</p>}
        <pre>{preview || event.title}</pre>
        {pending && (
          <div className="decision-actions">
            {approvalDecisions(event).map((d) => (
              <button
                key={d}
                className={d === 'allow' ? 'primary' : d === 'deny' ? 'decision-deny' : ''}
                disabled={busy}
                onClick={() => send(api + '/respond', { decision: d })}
              >
                {decisionLabels[d]}
              </button>
            ))}
          </div>
        )}
      </section>
    )
  }
  if (event.kind === 'autopilot_disabled' || event.kind === 'run_failed')
    return (
      <section className="event-decision">
        <h3>失败详情</h3>
        {preview && <pre>{preview}</pre>}
        {event.kind === 'autopilot_disabled' ? (
          <a className="decision-link" href="#autopilots">
            打开自动任务 <Icon name="arrow-right" />
          </a>
        ) : (
          event.state !== 'archived' && (
            <button className="primary" disabled={busy} onClick={() => send(api + '/retry', {})}>
              重试
            </button>
          )
        )}
      </section>
    )
  if (event.kind === 'unblocked' && pending && event.task_id)
    return (
      <section className="event-decision">
        <h3>手动 Gate</h3>
        <p>{preview}</p>
        <button
          className="primary"
          disabled={busy}
          onClick={() => send('tasks/' + event.task_id + '/release', {})}
        >
          Gate 放行
        </button>
      </section>
    )
  return preview ? (
    <div className="event-decision">
      <pre>{preview}</pre>
    </div>
  ) : null
}

interface Props {
  events: InboxEvent[]
  tasks: Task[]
  view: InboxView
  setView: (view: InboxView) => void
  arrival: { focusId: string }
  open: (id: string) => void
  ui: UI
}

export function Inbox({ events, tasks, view, setView, arrival, open, ui }: Props) {
  const [selection, select] = useState(arrival.focusId)
  const previousIndex = useRef(0)
  const [checked, check] = useState<string[]>([])
  const list = useRef<HTMLDivElement>(null)
  const tasksById = new Map(tasks.map((t) => [t.id, t]))
  const index = events.findIndex((e) => e.id === selection)
  const cursor = index >= 0 ? index : nextSelection(events.length, previousIndex.current, 0)
  const active = events[cursor]
  const task = active?.task_id ? tasksById.get(active.task_id) : undefined

  useEffect(() => {
    select(arrival.focusId)
    previousIndex.current = 0
    check([])
  }, [view, arrival])
  useEffect(() => {
    if (!active) return
    previousIndex.current = cursor
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.id, cursor])

  const modify = (action: string, rows: InboxEvent[]) =>
    ui.act(async () => {
      if (!rows.length) return
      await host.request('inbox/bulk', {
        ids: rows.map((e) => e.id),
        action,
        ...(action === 'snooze' && { until: Date.now() + 30_000 }),
      })
      check([])
      ui.undo(action === 'archive' ? '已归档' : action === 'snooze' ? '已稍后提醒' : '已更新', async () => {
        for (const row of rows) {
          const inverse =
            action === 'read' || action === 'unread'
              ? row.is_read
                ? 'read'
                : 'unread'
              : row.state === 'archived'
                ? 'archive'
                : row.state === 'snoozed'
                  ? 'snooze'
                  : 'restore'
          await host.request('inbox/' + row.id + '/' + inverse, { until: row.snooze_until })
        }
      })
    })
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        document.querySelector('dialog[open], [role="dialog"]') ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return
      const k = e.key.toLowerCase()
      if (!active || !['j', 'k', 'e', 'h', 'u'].includes(k)) return
      e.preventDefault()
      if (k === 'j' || k === 'k') {
        const next = events[nextSelection(events.length, cursor, k === 'j' ? 1 : -1)]
        select(next.id)
        list.current
          ?.querySelector<HTMLButtonElement>(`[data-event-id="${CSS.escape(next.id)}"] .inbox-row-button`)
          ?.focus({ preventScroll: true })
      } else modify(k === 'e' ? 'archive' : k === 'h' ? 'snooze' : active.is_read ? 'unread' : 'read', [active])
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const checkedEvents = events.filter((e) => checked.includes(e.id))
  return (
    <section id="inbox-view" className="inbox-split">
      <div className="inbox-list">
        <div className="inbox-tools">
          <div className="inbox-tabs" role="group" aria-label="事件状态">
            {views.map((v) => (
              <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>
                {viewNames[v]}
              </button>
            ))}
          </div>
          {checkedEvents.length > 0 && view !== 'archived' && (
            <button className="bulk-archive" onClick={() => modify('archive', checkedEvents)}>
              批量归档 ({checkedEvents.length})
            </button>
          )}
        </div>
        <div className="inbox-scroll" ref={list}>
          {events.map((ev) => {
            const linked = ev.task_id ? tasksById.get(ev.task_id) : undefined
            const title = linked?.title || ev.title
            const snippet = eventPreview(ev) || linked?.description
            return (
              <article
                key={ev.id}
                data-event-id={ev.id}
                data-task-id={ev.task_id ?? ''}
                data-kind={ev.kind}
                className={'inbox-row' + (ev.id === active?.id ? ' focused' : '')}
                onClick={() => select(ev.id)}
              >
                <input
                  type="checkbox"
                  aria-label={'选择 ' + title}
                  checked={checked.includes(ev.id)}
                  onChange={(e) => {
                    const value = e.target.checked
                    check((prev) => (value ? [...prev, ev.id] : prev.filter((id) => id !== ev.id)))
                  }}
                />
                <button
                  className="inbox-row-button"
                  aria-label={title}
                  aria-pressed={active?.id === ev.id}
                  onClick={() => select(ev.id)}
                >
                  <span className="inbox-row-top">
                    <span>
                      {!ev.is_read && <i className="unread" aria-label="未读" />}
                      {eventNames[ev.kind] ?? ev.kind}
                    </span>
                    <time dateTime={ev.created_at} title={new Date(ev.created_at).toLocaleString('zh-CN')}>
                      {clockTime.format(new Date(ev.created_at))}
                    </time>
                  </span>
                  <strong>{title}</strong>
                  {snippet && <span className="inbox-snippet">{snippet}</span>}
                </button>
              </article>
            )
          })}
          {!events.length && (
            <p className="inbox-empty">
              这里没有{view === 'inbox' ? '待处理' : view === 'snoozed' ? '稍后提醒' : '已归档'}的事件
            </p>
          )}
        </div>
        <div className="inbox-keys">
          <span>
            <kbd>J</kbd> <kbd>K</kbd> 切换
          </span>
          <span>
            <kbd>E</kbd> 归档
          </span>
          <span>
            <kbd>H</kbd> 稍后
          </span>
          <span>
            <kbd>U</kbd> 已读
          </span>
        </div>
      </div>
      {active ? (
        <section className="inbox-detail" aria-label="事件详情" data-focused-id={active.id} key={active.id}>
          <div className="event-head">
            <span className="event-kind" data-kind={active.kind}>
              {eventNames[active.kind] ?? active.kind}
            </span>
            {task && <span className="event-route">{[task.node_id, task.agent].filter(Boolean).join(' / ')}</span>}
            <div className="event-controls">
              {active.state === 'inbox' && <button onClick={() => modify('snooze', [active])}>稍后 30 秒</button>}
              {active.state !== 'archived' && <button onClick={() => modify('archive', [active])}>归档</button>}
              {active.state !== 'inbox' && <button onClick={() => modify('restore', [active])}>恢复</button>}
              <button onClick={() => modify(active.is_read ? 'unread' : 'read', [active])}>
                {active.is_read ? '标为未读' : '标为已读'}
              </button>
            </div>
          </div>
          <div className="event-heading">
            <h2>{task?.title || active.title}</h2>
            {active.task_id && (
              <button className="open-event-task" onClick={() => active.task_id && open(active.task_id)}>
                {['in_review', 'review_completed'].includes(active.kind) ? '查看摘要与审查' : '打开任务'}
                <Icon name="arrow-right" />
              </button>
            )}
          </div>
          {task?.description && <p className="event-description">{task.description}</p>}
          <DecisionPanel event={active} ui={ui} />
        </section>
      ) : (
        <div className="inbox-idle">
          <Icon name="inbox" />
          <span>没有选中的事件</span>
        </div>
      )}
    </section>
  )
}
