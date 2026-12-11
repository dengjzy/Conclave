import { useEffect, useState } from 'react'
import { host } from './host'
import { RunKnowledge, RateRun } from './ProjectKnowledge'
import { Routing, routing } from './TaskForm'
import { labels, type Catalog, type Run, type Task, type UI } from './workbench'
export function TaskPreview({
  task,
  catalog,
  close,
  revision,
  ui,
}: {
  task: Task
  catalog: Catalog
  close: () => void
  revision: number
  ui: UI
}) {
  const [runs, setRuns] = useState<Run[]>([])
  const [summary, setSummary] = useState('')
  const [editing, edit] = useState(false)
  const [note, setNote] = useState('')
  const [reviewer, setReviewer] = useState('')
  const route = 'tasks/' + task.id
  useEffect(() => {
    let live = true
    Promise.all([
      host.request<{ runs: Run[] }>(route + '/runs'),
      host.request<{ summary: string | null }>(route + '/summary'),
    ])
      .then(([r, s]) => {
        if (live) {
          setRuns(r.runs)
          setSummary(s.summary ?? '')
        }
      })
      .catch((e) => {
        if (live)
          ui.act(async () => {
            throw e
          })
      })
    return () => {
      live = false
    }
  }, [route, revision])
  const action = (name: string, body: unknown = {}) =>
    ui.act(async () => {
      await host.request(route + '/' + name, body)
    })
  return (
    <aside className="drawer" role="dialog" aria-label={task.title}>
      <header>
        <span className="status" data-stage={task.status}>
          {labels[task.status]}
        </span>
        <button aria-label="关闭" onClick={close}>
          ×
        </button>
      </header>
      <h2>{task.title}</h2>
      <p>{task.description}</p>
      <button onClick={() => { location.hash = 'dag/' + task.id; close() }}>打开子任务与 DAG</button>
      {task.error && <p role="alert">{task.error}</p>}
      <section>
        <header>
          <h3>执行设置</h3>
          <button onClick={() => edit(!editing)}>{editing ? '取消编辑' : '编辑'}</button>
        </header>
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const data = routing(new FormData(e.currentTarget))
              ui.act(async () => {
                await host.request(
                  route,
                  {
                    ...data,
                    agent: data.agent ?? null,
                    model: data.model ?? null,
                    effort: data.effort ?? null,
                    branch: data.branch ?? null,
                  },
                  'PATCH',
                )
                edit(false)
              })
            }}
          >
            <Routing catalog={catalog} task={task} />
            <button>保存设置</button>
          </form>
        ) : (
          <p>
            {task.node_id} / {task.agent || '默认 Agent'} · {task.model || '默认模型'}
            {task.use_worktree ? ' · Worktree' : ''}
          </p>
        )}
      </section>
      <div className="actions">
        {task.status === 'backlog' && (
          <button
            onClick={() =>
              ui.act(async () => {
                await host.request(route, { status: 'todo' }, 'PATCH')
              })
            }
          >
            移至 Todo
          </button>
        )}
        {!task.line_id && (
          <button className="primary" onClick={() => action('dispatch')}>
            派活
          </button>
        )}
        {task.line_id && (
          <a href={host.lineUrl(catalog.conclaveUrl, task.line_id)} target="_blank" rel="noreferrer" onClick={event => {
            event.preventDefault()
            host.openExternal(event.currentTarget.href)
          }}>
            在 Conclave 中打开
          </a>
        )}
        {task.status === 'in_review' && (
          <button className="primary" onClick={() => action('approve')}>
            验收完成
          </button>
        )}
        {task.status === 'done' && <button onClick={() => action('archive')}>归档</button>}
      </div>
      <RunKnowledge task={task} runs={runs} revision={revision} ui={ui} />
      <section>
        <h3>Run 时间线</h3>
        {runs.length === 0 && <p>尚未派活</p>}
        <ol className="timeline">
          {runs.map((r) => (
            <li key={r.id}>
              <strong>{r.role}</strong> · {r.status}
              <div>
                {r.node_id} / {r.agent} {r.model}
              </div>
              {r.commit_to && (
                <code>
                  {r.commit_from?.slice(0, 8)}..{r.commit_to.slice(0, 8)}
                </code>
              )}
              {r.role === 'review' && r.status === 'completed' && (
                <button onClick={() => ui.act(async () => {
                  const reply = await host.request<{summary:string|null}>(route + '/runs/' + r.id + '/review-summary')
                  if (!reply.summary) throw new Error('审查回复尚未就绪')
                  setNote(reply.summary)
                })}>将审查意见填入反馈</button>
              )}
              <RateRun run={r} ui={ui} />
            </li>
          ))}
        </ol>
      </section>
      {summary && (
        <section id="detail-summary">
          <h3>工作摘要</h3>
          <pre>{summary}</pre>
        </section>
      )}
      {task.status === 'in_review' && (
        <section>
          <h3>交叉 Review</h3>
          <label>
            审查 Agent
            <select value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
              <option value="">选择节点与 Agent</option>
              {catalog.agents.map((a) => (
                <option key={a.nodeId + a.id} value={JSON.stringify([a.nodeId, a.id])}>
                  {a.nodeId} / {a.label}
                </option>
              ))}
            </select>
          </label>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!reviewer) return
              const [nodeId, agent] = JSON.parse(reviewer)
              const model = new FormData(e.currentTarget).get('model')
              action('review', { nodeId, agent, model: model || undefined })
            }}
          >
            <label>
              审查模型
              <input name="model" />
            </label>
            <button disabled={!reviewer}>启动审查</button>
          </form>
          <label>
            修改意见
            <textarea value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button disabled={!note.trim()} onClick={() => action('send-fixes', { note })}>
            发送反馈
          </button>
        </section>
      )}
    </aside>
  )
}
