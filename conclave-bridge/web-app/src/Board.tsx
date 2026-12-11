import { useState } from 'react'
import { host } from './host'
import {
  filterTasks,
  labels,
  statuses,
  type Catalog,
  type Filters,
  type Status,
  type Task,
  type UI,
} from './workbench'

export function Board({
  tasks,
  catalog,
  open,
  ui,
}: {
  tasks: Task[]
  catalog: Catalog
  open: (id: string) => void
  ui: UI
}) {
  const [list, showList] = useState(false)
  const [filters, setFilters] = useState<Filters>({ project: '', node: '', status: '', priority: '' })
  const [hover, setHover] = useState('')
  const visible = filterTasks(tasks, filters)
  function move(id: string, status: Status) {
    const task = tasks.find((t) => t.id === id)
    if (!task || status === task.status) return
    ui.act(async () => {
      await host.request('tasks/' + id, { status }, 'PATCH')
      ui.undo('已移至 ' + labels[status], async () => {
        await host.request('tasks/' + id, { status: task.status }, 'PATCH')
      })
    })
  }
  const filter = (key: keyof Filters, name: string, options: string[]) => (
    <label>
      {name}
      <select
        aria-label={'筛选' + name}
        value={filters[key]}
        onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
      >
        <option value="">全部</option>
        {options.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <section>
      <header>
        <h1>任务看板</h1>
        <nav className="tabs">
          <button aria-pressed={!list} onClick={() => showList(false)}>
            看板视图
          </button>
          <button aria-pressed={list} onClick={() => showList(true)}>
            列表视图
          </button>
        </nav>
      </header>
      <div className="filters">
        {filter('project', '项目', catalog.workspaceRoots)}
        {filter(
          'node',
          '节点',
          catalog.nodes.map((n) => n.id),
        )}
        {filter('status', '状态', [...statuses])}
        {filter('priority', '优先级', ['low', 'medium', 'high'])}
      </div>
      {list ? (
        <table>
          <thead>
            <tr>
              {['任务', '状态', '节点 / Agent', '优先级'].map((x) => (
                <th key={x}>{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => (
              <tr key={t.id}>
                <td>
                  <button className="title" onClick={() => open(t.id)}>
                    {t.title}
                  </button>
                </td>
                <td>{labels[t.status]}</td>
                <td>
                  {t.node_id} / {t.agent || '默认'}
                </td>
                <td>{t.priority}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="board">
          {statuses
            .filter((s) => (filters.status ? s === filters.status : s !== 'archived'))
            .map((s) => (
              <section
                key={s}
                className={'column ' + (hover === s ? 'over' : '')}
                data-status={s}
                onDragOver={(e) => {
                  e.preventDefault()
                  setHover(s)
                }}
                onDragLeave={() => setHover('')}
                onDrop={(e) => {
                  e.preventDefault()
                  setHover('')
                  move(e.dataTransfer.getData('text/plain'), s)
                }}
              >
                <h2>
                  <span className="status" data-stage={s}>
                    {labels[s]}
                  </span>
                  <small>{visible.filter((t) => t.status === s).length}</small>
                </h2>
                {visible
                  .filter((t) => t.status === s)
                  .map((t) => (
                    <article
                      className="task"
                      key={t.id}
                      data-task-id={t.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData('text/plain', t.id)}
                    >
                      <small>
                        {t.priority} · {t.node_id}
                      </small>
                      <h3>
                        <button className="title" onClick={() => open(t.id)}>
                          {t.title}
                        </button>
                      </h3>
                      <small>{[t.agent, t.model].filter(Boolean).join(' / ') || '默认 Agent'}</small>
                      {t.last_commit && <code>{t.last_commit.slice(0, 7)}</code>}
                    </article>
                  ))}
              </section>
            ))}
        </div>
      )}
    </section>
  )
}
