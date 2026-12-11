import { useEffect, useState } from 'react'
import { host } from './host'
import { nextSelection, type InboxEvent, type InboxView, type UI } from './workbench'

const names: Record<string, string> = {
  in_review: '待验收',
  review_completed: '审查完成',
  unblocked: '等待 Gate 放行',
  needs_approval: '请求授权',
  needs_question: '等待回答',
  run_failed: '运行失败',
  task_created: '任务已创建',
  external_imported: '已导入 CLI 会话',
  autopilot_disabled: '自动任务因连续失败已停用',
}
interface Question {
  id: string
  question?: string
  text?: string
  options?: { id?: string; label: string }[]
  multiSelect?: boolean
}
function ResponseForm({ event, ui }: { event: InboxEvent; ui: UI }) {
  const payload = JSON.parse(event.payload_json)
  const request = payload.request ?? {}
  const questions: Question[] = payload.questions ?? request.questions ?? []
  const respond = (body: unknown) =>
    ui.act(async () => {
      await host.request('inbox/' + event.id + '/respond', body)
    })
  if (event.kind === 'needs_approval')
    return (
      <div>
        <p>{request.title}</p>
        <div className="actions">
          {(request.decisions ?? ['allow', 'deny']).map((decision: string) => (
            <button key={decision} onClick={() => respond({ decision })}>
              {decision === 'allow' ? '允许一次' : decision === 'deny' ? '拒绝' : '本次会话允许'}
            </button>
          ))}
        </div>
      </div>
    )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const fields = new FormData(e.currentTarget)
        respond({
          decision: 'allow',
          answers: Object.fromEntries(questions.map((q) => [q.id, fields.getAll(q.id)])),
        })
      }}
    >
      {questions.map((q) => (
        <fieldset key={q.id}>
          <legend>{q.question || q.text || request.title}</legend>
          {q.options?.length ? (
            q.options.map((o) => (
              <label key={o.id || o.label} className="check">
                <input
                  type={q.multiSelect ? 'checkbox' : 'radio'}
                  required={!q.multiSelect}
                  name={q.id}
                  value={o.id || o.label}
                />
                {o.label}
              </label>
            ))
          ) : (
            <input name={q.id} required />
          )}
        </fieldset>
      ))}
      <button disabled={!questions.length}>提交回答</button>
    </form>
  )
}
export function Inbox({
  events,
  view,
  setView,
  open,
  ui,
}: {
  events: InboxEvent[]
  view: InboxView
  setView: (v: InboxView) => void
  open: (id: string) => void
  ui: UI
}) {
  const [cursor, setCursor] = useState(0)
  const [checked, check] = useState<string[]>([])
  const active = events[Math.min(cursor, Math.max(0, events.length - 1))]
  useEffect(() => {
    setCursor(0)
    check([])
  }, [view])
  const modify = (action: string, rows: InboxEvent[]) =>
    ui.act(async () => {
      if (!rows.length) return
      await host.request('inbox/bulk', {
        ids: rows.map((e) => e.id),
        action,
        ...(action === 'snooze' && { until: Date.now() + 30 * 1000 }),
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
        document.querySelector('[role="dialog"]') ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return
      const k = e.key.toLowerCase()
      if (!active || !['j', 'k', 'e', 'h', 'u'].includes(k)) return
      e.preventDefault()
      if (k === 'j' || k === 'k') setCursor(nextSelection(events.length, cursor, k === 'j' ? 1 : -1))
      else modify(k === 'e' ? 'archive' : k === 'h' ? 'snooze' : active.is_read ? 'unread' : 'read', [active])
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <section id="inbox-view" className="reading">
      <header>
        <h1>收件箱</h1>
        {checked.length > 0 && (
          <button
            onClick={() =>
              modify(
                'archive',
                events.filter((e) => checked.includes(e.id)),
              )
            }
          >
            批量归档 ({checked.length})
          </button>
        )}
      </header>
      <nav className="tabs">
        {(['inbox', 'snoozed', 'archived'] as const).map((v, i) => (
          <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>
            {['Inbox', 'Snoozed', 'Archived'][i]}
          </button>
        ))}
      </nav>
      {!events.length && <p className="empty">这里没有待处理的事件</p>}
      {events.map((ev, i) => (
        <article
          key={ev.id}
          data-event-id={ev.id}
          data-task-id={ev.task_id}
          className={'event ' + (ev.id === active?.id ? 'focused' : '')}
          onFocus={() => setCursor(i)}
          onClick={() => setCursor(i)}
        >
          <input
            type="checkbox"
            aria-label={'选择 ' + ev.title}
            checked={checked.includes(ev.id)}
            onChange={() =>
              check(checked.includes(ev.id) ? checked.filter((id) => id !== ev.id) : [...checked, ev.id])
            }
          />
          <div>
            <small>
              {!ev.is_read && <span className="unread" aria-label="未读" />}
              {names[ev.kind] || ev.kind}
            </small>
            <h3>
              {ev.task_id ? (
                <button className="title" onClick={() => ev.task_id && open(ev.task_id)}>{ev.title}</button>
              ) : ev.title}
            </h3>
            {ev.id === active?.id && (
              <>
                {ev.kind === 'autopilot_disabled' && (
                  <div><p>{JSON.parse(ev.payload_json).error}</p><a href="#autopilots">打开自动任务</a></div>
                )}
                {ev.state === 'inbox' && ['needs_question', 'needs_approval'].includes(ev.kind) && (
                  <ResponseForm event={ev} ui={ui} />
                )}
                {ev.kind === 'unblocked' && ev.state === 'inbox' && (
                  <button onClick={() => ui.act(async () => { await host.request('tasks/' + ev.task_id + '/release', {}) })}>
                    Gate 放行
                  </button>
                )}
                {ev.kind === 'run_failed' && ev.state !== 'archived' && (
                  <button
                    onClick={() =>
                      ui.act(async () => {
                        await host.request('inbox/' + ev.id + '/retry', {})
                      })
                    }
                  >
                    重试
                  </button>
                )}
                {['in_review', 'review_completed'].includes(ev.kind) && (
                  <button onClick={() => ev.task_id && open(ev.task_id)}>查看摘要与审查</button>
                )}
                <div className="actions">
                  {ev.state !== 'archived' && <button onClick={() => modify('archive', [ev])}>归档</button>}
                  {ev.state === 'inbox' && <button onClick={() => modify('snooze', [ev])}>稍后 30 秒</button>}
                  {ev.state !== 'inbox' && <button onClick={() => modify('restore', [ev])}>恢复</button>}
                  <button onClick={() => modify(ev.is_read ? 'unread' : 'read', [ev])}>
                    {ev.is_read ? '标为未读' : '标为已读'}
                  </button>
                </div>
              </>
            )}
          </div>
        </article>
      ))}
    </section>
  )
}
