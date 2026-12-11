import { useEffect, useRef, useState, type FormEvent } from 'react'
import { RoutingHint } from './ProjectKnowledge'
import { host } from './host'
import { labels, type Catalog, type Status, type Task } from './workbench'
import { Icon } from './Icons'

export function Routing({
  catalog,
  task,
  initialProject,
}: {
  catalog: Catalog
  task?: Task
  initialProject?: string
}) {
  const [agent, setAgent] = useState(task?.agent ?? '')
  const [model, setModel] = useState(task?.model ?? '')
  const [projects, setProjects] = useState<{ node_id: string; project_dir: string }[]>([])
  useEffect(() => {
    let active = true
    host
      .request<{ projects: typeof projects }>('projects')
      .then((result) => {
        if (active) setProjects(result.projects)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  const [node, setNode] = useState(task?.node_id ?? 'local')
  const [directory, setDirectory] = useState(task?.project_dir ?? initialProject ?? '')
  const directories = [
    ...new Set([
      ...catalog.workspaceRoots,
      ...projects.filter((project) => project.node_id === node).map((project) => project.project_dir),
      ...(directory ? [directory] : []),
    ]),
  ]
  const nodes = catalog.nodes.length ? catalog.nodes : [{ id: 'local', label: 'Local' }]
  const agents = catalog.agents.filter((a) => a.nodeId === node)
  async function selectDirectory(value: string) {
    const path =
      value === '__browse__'
        ? await host.chooseDirectory(catalog.workspaceRoots, directory || directories[0])
        : value
    if (path) setDirectory(path)
  }
  return (
    <fieldset className="routing">
      <label>
        项目目录
        <select
          aria-label="项目目录"
          name="projectDir"
          value={directory || directories[0] || ''}
          onChange={(event) => void selectDirectory(event.target.value)}
        >
          {directories.map((dir) => (
            <option key={dir}>{dir}</option>
          ))}
          <option value="__browse__">选择其他目录…</option>
        </select>
      </label>
      <label>
        节点
        <select
          aria-label="节点"
          name="nodeId"
          value={node}
          onChange={(e) => {
            setNode(e.target.value)
            setAgent('')
            setModel('')
          }}
        >
          {!nodes.some((n) => n.id === node) && <option value={node}>{node} · 离线</option>}
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Agent
        <select
          aria-label="Agent"
          name="agent"
          value={agent}
          onChange={(e) => setAgent(e.target.value)}
          key={node}
        >
          <option value="">默认 Agent</option>
          {agent && !agents.some((a) => a.id === agent) && <option value={agent}>{agent}</option>}
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        模型
        <input name="model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="Agent 默认" />
      </label>
      <label>
        推理级别
        <input name="effort" defaultValue={task?.effort ?? ''} />
      </label>
      <label>
        权限模式
        <select aria-label="权限模式" name="permissionMode" defaultValue={task?.permission_mode ?? 'ask'}>
          <option>ask</option>
          <option>acceptEdits</option>
          <option>plan</option>
        </select>
      </label>
      <label>
        优先级
        <select aria-label="优先级" name="priority" defaultValue={task?.priority ?? 'medium'}>
          {Object.entries({ low: '低', medium: '中', high: '高' }).map(([p, label]) => (
            <option key={p} value={p}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        分支
        <input name="branch" defaultValue={task?.branch ?? ''} placeholder="当前分支" />
      </label>
      <label className="check">
        <input name="useWorktree" type="checkbox" defaultChecked={Boolean(task?.use_worktree)} />
        独立 Worktree
      </label>
      <RoutingHint node={node} agent={agent} model={model} />
    </fieldset>
  )
}
export function routing(form: FormData) {
  const data = Object.fromEntries(form)
  return {
    ...data,
    agent: data.agent || undefined,
    model: data.model || undefined,
    effort: data.effort || undefined,
    branch: data.branch || undefined,
    useWorktree: form.has('useWorktree'),
  }
}
export function TaskForm({
  catalog,
  close,
  created,
  initialStatus,
  initialProject,
}: {
  catalog: Catalog
  close: () => void
  created: (t: Task) => void
  initialStatus?: Status
  initialProject?: string
}) {
  const [agentMode, setMode] = useState(false)
  const [description, setDescription] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleField = useRef<HTMLInputElement>(null)
  const destination = !agentMode && initialStatus === 'todo' ? 'todo' : 'backlog'
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    titleField.current?.focus()
    return () => element?.close()
  }, [])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const data = routing(new FormData(e.currentTarget))
    try {
      const { task } = await host.request<{ task: Task }>(agentMode ? 'tasks/create-with-agent' : 'tasks', {
        ...data,
        status: destination,
        prompt: agentMode ? description : undefined,
      })
      if (dialog.current?.open) created(task)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-label="新建任务"
      className="task-modal"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="task-form-content">
        <header className="form-head">
          <h2>新建任务</h2>
          <button className="icon-btn" onClick={close} aria-label="关闭" title="关闭">
            <Icon name="close" />
          </button>
        </header>
        <form onSubmit={submit}>
          <div className="form-scroll">
            <div className="form-modes" role="group" aria-label="建卡方式">
              {['手动', '一句话建卡'].map((label, i) => (
                <button
                  type="button"
                  key={label}
                  disabled={busy}
                  aria-pressed={agentMode === Boolean(i)}
                  onClick={() => {
                    setMode(Boolean(i))
                    setError('')
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {!agentMode && (
              <label>
                标题
                <input
                  ref={titleField}
                  name="title"
                  required
                  maxLength={500}
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            )}
            <label>
              {agentMode ? '任务要求' : '描述'}
              <textarea
                name="description"
                required={agentMode}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
              />
            </label>
            <Routing catalog={catalog} initialProject={initialProject} />
            {error && (
              <p className="task-alert" role="alert">
                {error}
                {agentMode && (
                  <button type="button" onClick={() => setMode(false)}>
                    切回手动
                  </button>
                )}
              </p>
            )}
          </div>
          <footer className="form-footer">
            <span>
              创建至 <strong>{labels[destination]}</strong>
            </span>
            <button type="button" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={busy}>
              {busy ? '创建中…' : '创建任务'}
            </button>
          </footer>
        </form>
      </div>
    </dialog>
  )
}
