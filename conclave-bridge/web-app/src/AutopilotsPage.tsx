import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { host } from './host'
import type { Catalog, UI } from './workbench'
import './automation.css'

interface Job {
  id: string
  title: string
  cron: string
  projectDir: string
  nodeId: string
  enabled: boolean
  mode: 'run_only' | 'create_task'
  prompt?: string
  runbook_path?: string
  model?: string
  agent?: string
  consecutiveFailures: number
  failureLimit: number
  lastError?: string
}

interface Project {
  id: string
  name: string
  project_dir: string
  external_sync_since: number | null
}

function JobEditor({
  job,
  catalog,
  projects,
  close,
  ui,
}: {
  job?: Job
  catalog: Catalog
  projects: Project[]
  close: () => void
  ui: UI
}) {
  const [nodeId, node] = useState(job?.nodeId ?? 'local')
  const [busy, setBusy] = useState(false)
  const directories = new Set([...catalog.workspaceRoots, ...projects.map((project) => project.project_dir)])
  if (job) directories.add(job.projectDir)
  const agents = catalog.agents.filter((agent) => agent.nodeId === nodeId)
  const currentAgent = job?.nodeId === nodeId ? job.agent : undefined
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (key: string) => String(data.get(key) ?? '').trim()
    const fields = {
      title: text('title'),
      cron: text('cron'),
      projectDir: text('projectDir'),
      nodeId,
      mode: text('mode'),
      enabled: data.has('enabled'),
      failureLimit: Number(text('failureLimit')),
      prompt: text('prompt') || null,
      runbook_path: text('runbook') || null,
      model: text('model') || null,
      agent: text('agent') || null,
    }
    ui.act(async () => {
      setBusy(true)
      try {
        await host.request(job ? 'autopilots/' + job.id : 'autopilots', fields, job ? 'PATCH' : 'POST')
        close()
      } finally {
        setBusy(false)
      }
    })
  }
  return (
    <form className="automation-editor" onSubmit={submit} aria-label={job ? '编辑自动任务' : '创建自动任务'}>
      <label>
        名称
        <input autoFocus required maxLength={500} name="title" defaultValue={job?.title} />
      </label>
      <div className="automation-fields">
        <label>
          项目目录
          <select required name="projectDir" defaultValue={job?.projectDir}>
            {[...directories].map((dir) => (
              <option key={dir}>{dir}</option>
            ))}
          </select>
        </label>
        <label>
          Cron 表达式
          <input required name="cron" defaultValue={job?.cron ?? '0 9 * * 1-5'} />
        </label>
        <label>
          模式
          <select aria-label="模式" name="mode" defaultValue={job?.mode ?? 'create_task'}>
            <option value="create_task">创建任务并派活</option>
            <option value="run_only">仅运行 Line</option>
          </select>
        </label>
        <label>
          连续失败上限
          <input name="failureLimit" type="number" required min={1} max={100} defaultValue={job?.failureLimit ?? 3} />
        </label>
        <label>
          节点
          <select value={nodeId} onChange={(e) => node(e.target.value)}>
            {!catalog.nodes.some((n) => n.id === nodeId) && <option value={nodeId}>{nodeId}</option>}
            {catalog.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent
          <select aria-label="Agent" name="agent" key={nodeId} defaultValue={currentAgent ?? ''}>
            <option value="">跟随节点默认值</option>
            {currentAgent && !agents.some((a) => a.id === currentAgent) && (
              <option value={currentAgent}>{currentAgent}</option>
            )}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          模型
          <input name="model" defaultValue={job?.model} />
        </label>
        <label>
          Markdown 操作手册
          <input name="runbook" placeholder="docs/runbook.md" defaultValue={job?.runbook_path} />
        </label>
      </div>
      <label>
        任务说明
        <textarea rows={3} name="prompt" defaultValue={job?.prompt} />
      </label>
      <label className="check">
        <input type="checkbox" name="enabled" defaultChecked={job?.enabled ?? true} />
        按计划运行
      </label>
      <div className="actions">
        <button className="primary" disabled={busy}>
          保存自动任务
        </button>
        <button type="button" onClick={close}>
          取消
        </button>
      </div>
    </form>
  )
}

export function ExternalSessionTracking({ projects, ui }: { projects: Project[]; ui: UI }) {
  return (
    <section className="automation-tracking" aria-label="外部 CLI 会话">
      <h2>外部 CLI 会话</h2>
      {!projects.length && (
        <p className="empty">
          先在 <a href="#vault">Vault</a> 绑定项目，再跟踪该目录中新建的 CLI 会话。
        </p>
      )}
      {projects.map((project) => (
        <div key={project.id} className="automation-row">
          <div>
            <strong>{project.name}</strong>
            <small>{project.project_dir}</small>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={project.external_sync_since != null}
              aria-label={'跟踪 ' + project.name}
              onChange={(event) => {
                const enabled = event.target.checked
                ui.act(async () => {
                  await host.request('projects/' + project.id + '/external-sync', { enabled })
                })
              }}
            />
            自动跟踪
          </label>
        </div>
      ))}
    </section>
  )
}

export function AutopilotsPage({ catalog, revision, ui }: { catalog: Catalog; revision: number; ui: UI }) {
  const [jobs, list] = useState<Job[]>([])
  const [projects, projectList] = useState<Project[]>([])
  const [editing, edit] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  useEffect(() => {
    let live = true
    Promise.all([host.request<{ autopilots: Job[] }>('autopilots'), host.request<{ projects: Project[] }>('projects')])
      .then(([j, p]) => {
        if (live) {
          list(j.autopilots)
          projectList(p.projects)
          setError('')
        }
      })
      .catch((reason) => {
        if (live) setError(String(reason))
      })
    return () => {
      live = false
    }
  }, [revision])
  function run(job: Job) {
    ui.act(async () => {
      setBusy(job.id)
      try {
        const { result } = await host.request<{ result: { status: string; lineId: string; error: string } }>(
          'autopilots/' + job.id + '/run',
          {},
        )
        if (result.error) throw new Error(result.error)
        setStatus(job.title + ' 已派活 · ' + result.lineId)
      } finally {
        setBusy('')
      }
    })
  }
  return (
    <div className="reading automations">
      <header>
        <h1>自动任务</h1>
        <button onClick={() => edit('')}>新建自动任务</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {editing !== null && (
        <JobEditor
          key={editing}
          projects={projects}
          job={jobs.find((j) => j.id === editing)}
          catalog={catalog}
          ui={ui}
          close={() => edit(null)}
        />
      )}
      {jobs.length === 0 && editing === null && <p className="empty">还没有自动任务。</p>}
      {jobs.map((job) => (
        <section className="automation-row" key={job.id} aria-label={job.title}>
          <div>
            <h3>{job.title}</h3>
            <code>{job.cron}</code>
            <small>{job.mode === 'create_task' ? '创建任务并派活' : '仅运行 Line'}</small>
            {job.lastError && (
              <p role="status">
                {job.consecutiveFailures} 次连续失败 · {job.lastError}
              </p>
            )}
          </div>
          <div className="actions">
            <label className="check">
              <input
                type="checkbox"
                checked={job.enabled}
                aria-label={'启用 ' + job.title}
                onChange={(e) => {
                  const enabled = e.target.checked
                  ui.act(async () => {
                    await host.request('autopilots/' + job.id, { enabled }, 'PATCH')
                  })
                }}
              />
              启用
            </label>
            <button disabled={Boolean(busy)} onClick={() => run(job)}>
              立即试跑
            </button>
            <button onClick={() => edit(job.id)}>编辑</button>
            <button
              onClick={() => {
                if (window.confirm('删除自动任务「' + job.title + '」？'))
                  ui.act(async () => {
                    await host.request('autopilots/' + job.id, undefined, 'DELETE')
                  })
              }}
            >
              删除
            </button>
          </div>
        </section>
      ))}
      <ExternalSessionTracking projects={projects} ui={ui} />
    </div>
  )
}
