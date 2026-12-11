import { useState, type FormEvent } from 'react'
import { host } from './host'
import type { Catalog, Task } from './workbench'

export function Routing({ catalog, task }: { catalog: Catalog; task?: Task }) {
  const [node, setNode] = useState(task?.node_id ?? 'local')
  return (
    <fieldset className="routing">
      <label>
        项目目录
        <select aria-label="项目目录" name="projectDir" defaultValue={task?.project_dir}>
          {catalog.workspaceRoots.map((dir) => (
            <option key={dir}>{dir}</option>
          ))}
        </select>
      </label>
      <label>
        节点
        <select aria-label="节点" name="nodeId" value={node} onChange={(e) => setNode(e.target.value)}>
          {(catalog.nodes.length ? catalog.nodes : [{ id: 'local', label: 'Local' }]).map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Agent
        <select aria-label="Agent" name="agent" defaultValue={task?.agent ?? ''} key={node}>
          <option value="">默认 Agent</option>
          {catalog.agents
            .filter((a) => a.nodeId === node)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
        </select>
      </label>
      <label>
        模型
        <input name="model" defaultValue={task?.model ?? ''} placeholder="Agent 默认" />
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
          {['low', 'medium', 'high'].map((p) => (
            <option key={p}>{p}</option>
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
}: {
  catalog: Catalog
  close: () => void
  created: (t: Task) => void
}) {
  const [agentMode, setMode] = useState(false)
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const data = routing(new FormData(e.currentTarget))
    try {
      const { task } = await host.request<{ task: Task }>(agentMode ? 'tasks/create-with-agent' : 'tasks', {
        ...data,
        prompt: agentMode ? description : undefined,
      })
      created(task)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog open aria-label="新建任务" className="modal">
      <header>
        <h2>新建任务</h2>
        <button onClick={close} aria-label="关闭">
          ×
        </button>
      </header>
      <nav className="tabs">
        {['手动', '一句话建卡'].map((label, i) => (
          <button key={label} aria-pressed={agentMode === Boolean(i)} onClick={() => setMode(Boolean(i))}>
            {label}
          </button>
        ))}
      </nav>
      <form onSubmit={submit}>
        {!agentMode && (
          <label>
            标题
            <input name="title" required maxLength={500} autoFocus />
          </label>
        )}
        <label>
          {agentMode ? '任务要求' : '描述'}
          <textarea
            name="description"
            required={agentMode}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={4}
          />
        </label>
        <Routing catalog={catalog} />
        {error && (
          <p role="alert">
            {error}{' '}
            {agentMode && (
              <button type="button" onClick={() => setMode(false)}>
                切回手动
              </button>
            )}
          </p>
        )}
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? '创建中…' : '创建任务'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
