import { useEffect, useRef, useState, type DragEvent } from 'react'
import { host } from './host'
import { Icon } from './Icons'
import { labels, statuses, type Catalog, type Run, type Status, type Task, type UI } from './workbench'
import './board.css'

const priorities: Record<string, string> = { high: '高', medium: '中', low: '低' }

function Priority({ value }: { value: string }) {
  return (
    <span className="priority-badge" data-priority={value} title={'优先级 · ' + (priorities[value] || value)}>
      {priorities[value] || value}
    </span>
  )
}

function AgentMark({ agent }: { agent: string | null }) {
  return (
    <span aria-hidden="true" className="agent-mark">
      {agent ? agent.slice(0, 2).toUpperCase() : <Icon name="cpu" />}
    </span>
  )
}

type Usage = { contextUsedTokens?: number | null; contextWindowTokens?: number | null }
const tokenNumber = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function CardContext({ task, revision }: { task: Task; revision: number }) {
  const [usage, setUsage] = useState<Usage | null>(null)
  const active = task.status === 'in_progress'
  const detailRevision = active ? revision : task.updated_at
  useEffect(() => {
    let mounted = true
    const path = 'tasks/' + task.id
    async function load() {
      if (active) return (await host.request<{ usage: Usage | null }>(path + '/context')).usage
      const { runs } = await host.request<{ runs: Run[] }>(path + '/runs')
      const snapshot = runs.find((run) => run.line_id === task.line_id)?.usage_json
      return snapshot ? JSON.parse(snapshot) : null
    }
    void load().then(
      (value) => {
        if (mounted) setUsage(value)
      },
      () => {
        if (mounted) setUsage(null)
      },
    )
    return () => {
      mounted = false
    }
  }, [task.id, task.line_id, active, detailRevision])
  if (usage?.contextUsedTokens == null) return null
  const used = usage.contextUsedTokens
  const window = usage.contextWindowTokens
  return (
    <div className="card-context" aria-label="上下文用量">
      <div>
        <span>上下文</span>
        <code>
          {tokenNumber.format(used)}
          {window ? ' / ' + tokenNumber.format(window) : ' token'}
        </code>
      </div>
      {window != null && window > 0 && <progress aria-label="上下文占用" value={used} max={window} />}
    </div>
  )
}

function Card({
  task,
  catalog,
  open,
  childrenCount,
  selected,
  revision,
}: {
  task: Task
  catalog: Catalog
  open: (id: string) => void
  childrenCount: number
  selected: boolean
  revision: number
}) {
  const article = useRef<HTMLElement>(null)
  useEffect(() => {
    if (selected)
      article.current?.closest('.kanban-column')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  const node = catalog.nodes.find((n) => n.id === task.node_id)?.label ?? task.node_id
  const routing = [task.agent || '默认 Agent', task.model].filter(Boolean).join(' · ')
  return (
    <article
      ref={article}
      className="task-card"
      data-task-id={task.id}
      data-selected={selected}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <div className="card-top">
        <div className="card-identity">
          <code title={task.id}>{task.id.slice(0, 7)}</code>
          <Priority value={task.priority} />
        </div>
        <span className="node-tag" title={node}>
          {node}
        </span>
      </div>
      <h3>
        <button className="title" title={task.title} onClick={() => open(task.id)}>
          {task.title}
        </button>
      </h3>
      {task.error && (
        <p className="card-error" title={task.error}>
          {task.error}
        </p>
      )}
      {task.line_id && <CardContext key={task.line_id} task={task} revision={revision} />}
      <footer className="card-foot">
        <span className="agent-chip" title={routing}>
          <AgentMark agent={task.agent} />
          <span>{routing}</span>
        </span>
        {childrenCount > 0 ? (
          <a className="dag-chip" href={'#dag/' + task.id} aria-label={'打开 ' + task.title + ' 的 DAG'}>
            <Icon name="dag" />
            DAG {childrenCount}
          </a>
        ) : task.last_commit ? (
          <code className="commit-chip" title={task.last_commit}>
            {task.last_commit.slice(0, 7)}
          </code>
        ) : (
          Boolean(task.use_worktree) && (
            <span className="worktree-chip" title={task.branch || '独立 Worktree'}>
              Worktree
            </span>
          )
        )}
      </footer>
    </article>
  )
}

interface Props {
  tasks: Task[]
  allTasks?: Task[]
  catalog: Catalog
  open: (id: string) => void
  ui: UI
  list: boolean
  hideEmpty: boolean
  status: string
  create: (status: Status) => void
  selected: string
  revision: number
}

export function Board({
  tasks,
  allTasks,
  catalog,
  open,
  ui,
  list,
  hideEmpty,
  status,
  create,
  selected,
  revision,
}: Props) {
  const [hover, setHover] = useState('')
  function move(id: string, next: Status) {
    const task = tasks.find((t) => t.id === id)
    if (!task || next === task.status) return
    ui.act(async () => {
      await host.request('tasks/' + id, { status: next }, 'PATCH')
      ui.undo('已移至' + labels[next], async () => {
        await host.request('tasks/' + id, { status: task.status }, 'PATCH')
      })
    })
  }
  if (list)
    return (
      <div className="task-list-scroll">
        <table className="task-list" aria-label="任务列表">
          <thead>
            <tr>
              {['任务', '状态', '优先级', '执行节点', 'Agent 与模型'].map((heading) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => (
              <tr key={task.id} data-task-id={task.id} data-selected={selected === task.id}>
                <td>
                  <button className="title" onClick={() => open(task.id)}>
                    {task.title}
                  </button>
                </td>
                <td>
                  <span className="task-status" data-stage={task.status}>
                    {labels[task.status]}
                  </span>
                </td>
                <td>
                  <Priority value={task.priority} />
                </td>
                <td>{catalog.nodes.find((node) => node.id === task.node_id)?.label ?? task.node_id}</td>
                <td>
                  <span className="agent-chip">
                    <AgentMark agent={task.agent} />
                    {[task.agent || '默认 Agent', task.model].filter(Boolean).join(' · ')}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!tasks.length && <p className="board-no-results">没有匹配的任务</p>}
      </div>
    )
  const children = new Map<string, number>()
  for (const task of allTasks ?? tasks) {
    if (task.parent_id) children.set(task.parent_id, (children.get(task.parent_id) ?? 0) + 1)
  }
  const columns = statuses.filter((s) => (status ? s === status : s !== 'archived'))
  if (!status && hideEmpty && !tasks.length)
    return (
      <div className="board-empty">
        <p>没有匹配的任务</p>
        <button onClick={() => create('backlog')}>
          <Icon name="plus" />
          添加任务
        </button>
      </div>
    )
  const hiddenIntake =
    !status && hideEmpty
      ? (['backlog', 'todo'] as const).filter((s) => !tasks.some((task) => task.status === s))
      : []
  function dropTarget(s: Status) {
    return {
      'data-status': s,
      'data-over': s === hover,
      onDragOver(e: DragEvent<HTMLElement>) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setHover(s)
      },
      onDragLeave(e: DragEvent<HTMLElement>) {
        if (!e.currentTarget.contains(e.relatedTarget instanceof Node ? e.relatedTarget : null)) setHover('')
      },
      onDrop(e: DragEvent<HTMLElement>) {
        e.preventDefault()
        setHover('')
        move(e.dataTransfer.getData('text/plain'), s)
      },
    }
  }
  return (
    <div className="kanban-viewport" onDragEnd={() => setHover('')}>
      <div className="kanban" aria-label="任务看板">
        {columns.map((s) => {
          const cards = tasks.filter((t) => t.status === s)
          if (!status && hideEmpty && !cards.length) return null
          const destination = s === 'todo' ? 'todo' : 'backlog'
          const addLabel = '添加任务至' + labels[destination]
          return (
            <section key={s} className="kanban-column" {...dropTarget(s)}>
              <header className="column-head">
                <h2 className="task-status" data-stage={s}>
                  {labels[s]}
                  <span className="column-count">{cards.length}</span>
                </h2>
                <button
                  className="icon-btn column-add"
                  aria-label={addLabel}
                  title={addLabel}
                  onClick={() => create(destination)}
                >
                  <Icon name="plus" />
                </button>
              </header>
              <div className="column-cards">
                {cards.map((task) => (
                  <Card
                    key={task.id}
                    task={task}
                    catalog={catalog}
                    open={open}
                    revision={revision}
                    childrenCount={children.get(task.id) ?? 0}
                    selected={selected === task.id}
                  />
                ))}
                {!cards.length && (
                  <button className="empty-add" title={addLabel} onClick={() => create(destination)}>
                    <Icon name="plus" />
                    添加任务
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
      {hiddenIntake.length > 0 && (
        <div className="intake-drops">
          {hiddenIntake.map((s) => (
            <button key={s} {...dropTarget(s)} onClick={() => create(s)} title={'添加或拖入任务至' + labels[s]}>
              <Icon name="plus" />
              {labels[s]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
