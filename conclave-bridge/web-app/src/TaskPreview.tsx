import { useEffect, useRef, useState } from 'react'
import { host } from './host'
import { Icon } from './Icons'
import { DocumentText, RunKnowledge, RateRun } from './ProjectKnowledge'
import { Routing, routing } from './TaskForm'
import { labels, type Catalog, type Run, type Task, type UI } from './workbench'

const runState: Record<string, string> = {
  queued: '排队中',
  awaiting: '等待响应',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
}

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
  const [runs, setRuns] = useState<Run[]>()
  const [summary, setSummary] = useState('')
  const [editing, edit] = useState(false)
  const [note, setNote] = useState('')
  const [reviewer, setReviewer] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const route = 'tasks/' + task.id
  useEffect(() => {
    const previous = document.activeElement
    heading.current?.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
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
  const node = catalog.nodes.find((n) => n.id === task.node_id)?.label || task.node_id
  const worktree =
    task.use_worktree === null
      ? task.project_id
        ? '独立 Worktree'
        : '项目默认'
      : task.use_worktree
        ? '独立 Worktree'
        : '项目目录'
  return (
    <aside className="drawer" role="dialog" aria-label={task.title}>
      <header className="drawer-head">
        <span className="task-status status-pill" data-stage={task.status}>
          {labels[task.status]}
        </span>
        <button
          className="drawer-dag"
          onClick={() => {
            location.hash = 'dag/' + task.id
            close()
          }}
        >
          <Icon name="dag" />
          打开子任务与 DAG
        </button>
        <button className="icon-btn" aria-label="关闭" title="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="drawer-body">
        <div className="task-intro">
          <h2 ref={heading} tabIndex={-1}>
            {task.title}
          </h2>
          {task.description && <p className="task-description">{task.description}</p>}
          {task.error && (
            <p className="task-alert" role="alert">
              {task.error}
            </p>
          )}
          <div className="preview-actions">
            {task.line_id ? (
              <a
                className="primary"
                href={host.lineUrl(catalog.conclaveUrl, task.line_id)}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  event.preventDefault()
                  host.openExternal(event.currentTarget.href)
                }}
              >
                在 Conclave 中打开
                <Icon name="external" />
              </a>
            ) : (
              <button className="primary" onClick={() => action('dispatch')}>
                <Icon name="play" />
                派活
              </button>
            )}
            <button onClick={() => edit(!editing)} aria-expanded={editing}>
              <Icon name="edit" />
              {editing ? '取消编辑' : '编辑'}
            </button>
          </div>
        </div>
        {editing ? (
          <form
            className="route-edit"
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
          <dl className="property-grid">
            <dt>执行节点</dt>
            <dd data-property="node" title={task.node_id}>
              {node}
            </dd>
            <dt>Agent 与模型</dt>
            <dd data-property="agent">
              {task.agent || '默认 Agent'} · {task.model || '默认模型'}
            </dd>
            <dt>分支与 Worktree</dt>
            <dd data-property="branch">
              <code>{task.branch || '当前分支'}</code> · {worktree}
            </dd>
            <dt>权限模式</dt>
            <dd>
              <code>{task.permission_mode}</code>
            </dd>
          </dl>
        )}
        {runs && <RunKnowledge task={task} runs={runs} revision={revision} ui={ui} />}
        <section className="run-history" aria-label="Run 时间线">
          <header className="section-head">
            <h3>Run 时间线</h3>
            {runs && <small>{runs.length} 次运行</small>}
          </header>
          {!runs ? (
            <p>正在读取运行记录…</p>
          ) : !runs.length ? (
            <p>尚未派活</p>
          ) : (
            <ol className="timeline">
              {runs.map((run) => (
                <li key={run.id} data-run-state={run.status}>
                  <header>
                    <strong>
                      {run.role} · {runState[run.status] ?? run.status}
                    </strong>
                    <time dateTime={run.started_at} title={new Date(run.started_at).toLocaleString('zh-CN')}>
                      {new Date(run.started_at).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                  </header>
                  <p>{[run.node_id, run.agent, run.model].filter(Boolean).join(' / ')}</p>
                  {run.commit_to && (
                    <code className="run-commit">
                      <Icon name="git-commit" />
                      {run.commit_from && run.commit_from.slice(0, 7) + '..'}
                      {run.commit_to.slice(0, 7)}
                    </code>
                  )}
                  {run.role === 'review' && run.status === 'completed' && (
                    <button
                      onClick={() =>
                        ui.act(async () => {
                          const reply = await host.request<{ summary: string | null }>(
                            route + '/runs/' + run.id + '/review-summary',
                          )
                          if (!reply.summary) throw new Error('审查回复尚未就绪')
                          setNote(reply.summary)
                        })
                      }
                    >
                      将审查意见填入反馈
                    </button>
                  )}
                  <RateRun run={run} ui={ui} />
                </li>
              ))}
            </ol>
          )}
        </section>
        {summary && (
          <section id="detail-summary">
            <h3>工作摘要</h3>
            <DocumentText doc={{ path: 'summary.md', content: summary, revision: '' }} />
          </section>
        )}
        {task.status === 'in_review' && (
          <section className="cross-review">
            <h3>交叉 Review</h3>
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
              <label>
                审查模型
                <input name="model" placeholder="Agent 默认" />
              </label>
              <button disabled={!reviewer}>启动审查</button>
            </form>
            <label>
              修改意见
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
            </label>
            <div className="review-actions">
              <button disabled={!note.trim()} onClick={() => action('send-fixes', { note })}>
                发送反馈
              </button>
              <button onClick={() => action('approve')}>
                <Icon name="check" />
                验收完成
              </button>
            </div>
          </section>
        )}
        {task.status === 'backlog' && (
          <button
            className="drawer-secondary-action"
            onClick={() =>
              ui.act(async () => {
                await host.request(route, { status: 'todo' }, 'PATCH')
              })
            }
          >
            移至待开始
          </button>
        )}
        {task.status === 'done' && (
          <button className="drawer-secondary-action" onClick={() => action('archive')}>
            <Icon name="archive" />
            归档
          </button>
        )}
      </div>
    </aside>
  )
}
