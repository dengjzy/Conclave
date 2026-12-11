import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from './Icons'
import { host } from './host'
import type { Run, Task, UI } from './workbench'
import './project-knowledge.css'

type Project = { id: string; name: string; project_dir: string }
type Doc = { path: string; content: string; revision: string }
type Vault = { files: Doc[]; root: string; settings: { vaultDir: string | null; autoDistill: boolean } }
type Fresh = {
  autoFreshResume: boolean
  thresholdTokens: number
  windowRatio: number | null
  modelThresholds: Record<string, number>
}
type Group = {
  nodeId: string
  agent: string | null
  model: string | null
  role: string
  runs: number
  decided: number
  firstPassRate: number | null
  medianDurationMs: number | null
  averageCostUsd: number | null
  pricedRuns: number
  averageTokens: number | null
  savedTokensEst: number
  averageRating: number | null
}
type Stats = { groups: Group[] }
type Props = { revision: number; ui: UI }

function useResource<T>(path: string, revision: number) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!path) return
    let live = true
    host.request<T>(path).then(
      (data) => {
        if (live) setResult({ path, data })
      },
      (error) => {
        if (live) setResult({ path, error: error instanceof Error ? error.message : String(error) })
      },
    )
    return () => {
      live = false
    }
  }, [path, revision])
  return result?.path === path ? result : undefined
}

const number = (value: number | null, digits = 0) =>
  value === null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: digits })
const percent = (value: number | null) => (value === null ? '—' : number(value * 100, 1) + '%')

export function DocumentText({
  doc,
  files = [],
  select,
}: {
  doc: Doc
  files?: Doc[]
  select?: (path: string) => void
}) {
  function inline(line: string) {
    return line.split(/(\[[^\]]+\]\([^\s)]+\))/g).map((part, index) => {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
      if (!link) return part
      let target: URL
      try {
        target = new URL(link[2], 'https://vault.local/' + doc.path)
      } catch {
        return part
      }
      const file = files.find(
        (file) => target.origin === 'https://vault.local' && file.path === target.pathname.slice(1),
      )
      return file && select ? (
        <button className="vault-link" key={index} onClick={() => select(file.path)}>
          {link[1]}
        </button>
      ) : (
        <span key={index} title={link[2]}>
          {link[1]}
        </span>
      )
    })
  }
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(doc.content)
  const content = doc.content.slice(frontMatter?.[0].length ?? 0).replace(/^<!-- ccb:[a-f0-9]{64} -->\n?/gm, '')
  return (
    <div className="vault-prose">
      {content.split(/(```[^\n]*\n[\s\S]*?```)/g).map((chunk, i) =>
        chunk.startsWith('```') ? (
          <pre key={i}>{chunk.slice(chunk.indexOf('\n') + 1, -3)}</pre>
        ) : (
          chunk
            .split(/\n\s*\n/)
            .filter(Boolean)
            .map((block, j) => {
              const key = i + ':' + j
              const heading = /^(#{1,6}) (.+)$/.exec(block.trim())
              if (heading)
                return heading[1].length === 1 ? <h3 key={key}>{heading[2]}</h3> : <h4 key={key}>{heading[2]}</h4>
              const lines = block.trim().split('\n')
              if (lines.every((line) => line.startsWith('- ')))
                return (
                  <ul key={key}>
                    {lines.map((line, k) => (
                      <li key={k}>{inline(line.slice(2))}</li>
                    ))}
                  </ul>
                )
              if (lines.every((line) => line.startsWith('> ')))
                return <blockquote key={key}>{inline(lines.map((line) => line.slice(2)).join('\n'))}</blockquote>
              return <p key={key}>{inline(block.trim())}</p>
            })
        ),
      )}
      {frontMatter && (
        <details className="document-metadata">
          <summary>文档属性</summary>
          <pre>{frontMatter[1]}</pre>
        </details>
      )}
    </div>
  )
}

function VaultDocument({
  doc,
  path,
  ui,
  files,
  select,
}: {
  doc: Doc
  path: string
  ui: UI
  files: Doc[]
  select: (path: string) => void
}) {
  const [editing, edit] = useState(false)
  const [base, setBase] = useState(doc)
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    ui.act(async () => {
      await host.request(
        path + '/memory',
        { content: fields.get('content'), expectedRevision: base.revision, editToken: fields.get('editToken') },
        'PUT',
      )
      edit(false)
    })
  }
  return (
    <article className="vault-document">
      <header className="document-toolbar">
        <span className="document-name">
          <Icon name="file" />
          {doc.path}
        </span>
        {doc.path === 'MEMORY.md' && !editing && (
          <button
            onClick={() => {
              setBase(doc)
              edit(true)
            }}
          >
            编辑记忆
          </button>
        )}
      </header>
      {editing ? (
        <form onSubmit={save}>
          <label>
            Markdown
            <textarea name="content" rows={14} defaultValue={base.content} required />
          </label>
          <label>
            记忆编辑密钥
            <input type="password" name="editToken" required autoComplete="off" />
          </label>
          <footer>
            <button type="button" onClick={() => edit(false)}>
              取消
            </button>
            <button className="primary">保存记忆</button>
          </footer>
        </form>
      ) : (
        <DocumentText doc={doc} files={files} select={select} />
      )}
    </article>
  )
}

export function VaultPage({ revision, ui }: Props) {
  const projects = useResource<{ projects: Project[] }>('projects', revision)
  const [selection, select] = useState('')
  const list = projects?.data?.projects ?? []
  const project = list.find((item) => item.id === selection) ?? list[0]
  const path = project ? 'projects/' + project.id + '/vault' : ''
  const vault = useResource<Vault>(path, revision)
  const [file, setFile] = useState('understanding.md')
  const doc = vault?.data?.files.find((item) => item.path === file) ?? vault?.data?.files[0]
  const [adding, setAdding] = useState(false)
  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    ui.act(async () => {
      const result = await host.request<{ project: Project }>('projects', {
        name: data.get('name'),
        projectDir: data.get('dir'),
      })
      select(result.project.id)
      setAdding(false)
    })
  }
  const folders = new Map<string, Doc[]>()
  for (const item of vault?.data?.files ?? []) {
    const dir = item.path.slice(0, Math.max(0, item.path.lastIndexOf('/')))
    const group = folders.get(dir)
    if (group) group.push(item)
    else folders.set(dir, [item])
  }
  const error = projects?.error || vault?.error
  return (
    <div className="knowledge-page vault-page">
      <div className="knowledge-controls">
        {list.length > 0 && (
          <label className="project-picker">
            <Icon name="folder" />
            <select aria-label="项目" value={project?.id} onChange={(e) => select(e.target.value)}>
              {list.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <button onClick={() => setAdding(!adding)}>
          {!adding && <Icon name="plus" />}
          {adding ? '取消' : '登记项目'}
        </button>
      </div>
      {adding && (
        <form className="vault-form" onSubmit={add}>
          <h2>登记项目</h2>
          <label>
            项目名称
            <input name="name" required autoFocus />
          </label>
          <label>
            代码目录
            <input name="dir" required placeholder="绝对路径" />
          </label>
          <button className="primary">保存项目</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {!list.length && projects?.data && <p className="knowledge-empty">登记代码项目后可查看它的文档。</p>}
      {vault?.data && (
        <>
          <div className="vault-reader">
            <nav aria-label="Vault 文档">
              <h2>
                <Icon name="book" />
                项目文档 <small>{vault.data.files.length}</small>
              </h2>
              {[...folders].map(([folder, docs]) => (
                <div className="vault-folder" key={folder}>
                  {folder && (
                    <span className="vault-folder-name">
                      <Icon name="folder" />
                      {folder}
                    </span>
                  )}
                  {docs.map((f) => (
                    <button
                      key={f.path}
                      title={f.path}
                      aria-label={f.path}
                      aria-current={doc?.path === f.path ? 'page' : undefined}
                      onClick={() => setFile(f.path)}
                    >
                      <Icon name="file" />
                      <span>{f.path.split('/').pop()}</span>
                    </button>
                  ))}
                </div>
              ))}
            </nav>
            {doc ? (
              <VaultDocument
                key={path + doc.path}
                doc={doc}
                path={path}
                ui={ui}
                files={vault.data.files}
                select={setFile}
              />
            ) : (
              <p className="knowledge-empty">当前项目还没有文档。</p>
            )}
          </div>
          <details className="vault-settings">
            <summary>
              <Icon name="settings" />
              Vault 设置
              <Icon name="chevron-down" />
            </summary>
            <form
              key={path + vault.data.root + vault.data.settings.autoDistill}
              onSubmit={(e) => {
                e.preventDefault()
                const form = new FormData(e.currentTarget)
                ui.act(async () => {
                  await host.request(
                    path,
                    { autoDistill: form.has('autoDistill'), vaultDir: form.get('vaultDir') || null },
                    'PATCH',
                  )
                })
              }}
            >
              <label>
                独立文档目录
                <input
                  name="vaultDir"
                  defaultValue={vault.data.settings.vaultDir ?? ''}
                  placeholder={vault.data.root}
                />
              </label>
              <label className="check">
                <input type="checkbox" name="autoDistill" defaultChecked={vault.data.settings.autoDistill} />
                验收后自动提炼
              </label>
              <button>保存 Vault 设置</button>
            </form>
          </details>
        </>
      )}
    </div>
  )
}

function FreshSettings({ revision, ui }: Props) {
  const resource = useResource<{ settings: Fresh }>('fresh-resume/settings', revision)
  const settings = resource?.data?.settings
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    ui.act(async () => {
      const thresholds: Record<string, number> = {}
      for (const line of String(data.get('models'))
        .split('\n')
        .filter((line) => line.trim())) {
        const index = line.lastIndexOf('=')
        if (index < 1) throw new Error('每行填写 模型名=token 数')
        thresholds[line.slice(0, index).trim()] = Number(line.slice(index + 1))
      }
      await host.request(
        'fresh-resume/settings',
        {
          autoFreshResume: data.has('enabled'),
          thresholdTokens: Number(data.get('threshold')),
          windowRatio: data.get('ratio') ? Number(data.get('ratio')) / 100 : null,
          modelThresholds: thresholds,
        },
        'PATCH',
      )
    })
  }
  return (
    <details className="vault-settings fresh-settings">
      <summary>
        <Icon name="settings" />
        带摘要新开设置
        <Icon name="chevron-down" />
      </summary>
      {resource?.error && <p role="alert">{resource.error}</p>}
      {settings && (
        <form key={JSON.stringify(settings)} onSubmit={save}>
          <label className="check">
            <input name="enabled" type="checkbox" defaultChecked={settings.autoFreshResume} />
            反馈或打回时自动带摘要新开
          </label>
          <label>
            上下文阈值（token）
            <input
              name="threshold"
              type="number"
              min="1"
              step="1"
              defaultValue={settings.thresholdTokens}
              required
            />
          </label>
          <label>
            窗口占用阈值（%）
            <input
              name="ratio"
              type="number"
              min="0.01"
              max="100"
              step="0.01"
              defaultValue={settings.windowRatio === null ? '' : settings.windowRatio * 100}
              placeholder="关闭"
            />
          </label>
          <label>
            各模型的 token 阈值
            <textarea
              name="models"
              rows={3}
              defaultValue={Object.entries(settings.modelThresholds)
                .map((pair) => pair.join('='))
                .join('\n')}
              placeholder="模型名=512000"
            />
          </label>
          <button>保存新开设置</button>
        </form>
      )}
    </details>
  )
}

export function StatsPage({ revision, ui }: Props) {
  const stats = useResource<Stats>('stats', revision)
  const groups = stats?.data?.groups ?? []
  const totals = groups.reduce(
    (total, g) => ({
      runs: total.runs + g.runs,
      decided: total.decided + g.decided,
      passed: total.passed + (g.firstPassRate ?? 0) * g.decided,
      saved: total.saved + g.savedTokensEst,
    }),
    { runs: 0, decided: 0, passed: 0, saved: 0 },
  )
  return (
    <div className="knowledge-page stats-page">
      {stats?.error && <p role="alert">{stats.error}</p>}
      {stats?.data && (
        <>
          <dl className="stats-metrics">
            <div>
              <dt>运行次数</dt>
              <dd>{number(totals.runs)}</dd>
            </div>
            <div>
              <dt>一次通过率</dt>
              <dd>{percent(totals.decided ? totals.passed / totals.decided : null)}</dd>
            </div>
            <div>
              <dt>已判定</dt>
              <dd>{number(totals.decided)}</dd>
            </div>
            <div>
              <dt>预计节省 token</dt>
              <dd>{number(totals.saved)}</dd>
            </div>
          </dl>
          {groups.length ? (
            <section className="stats-report">
              <h2>运行明细</h2>
              <div className="stats-scroll">
                <table className="stats-table" aria-label="按节点、Agent、模型与角色统计 Run">
                  <thead>
                    <tr>
                      {[
                        '执行配置',
                        '角色',
                        'Run',
                        '一次通过率',
                        '中位耗时',
                        '平均 token',
                        '平均费用（USD）',
                        '节省 token',
                        '评分',
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={JSON.stringify([g.nodeId, g.agent, g.model, g.role])}>
                        <th scope="row">
                          {g.agent ?? '默认 Agent'} / {g.model ?? '默认模型'}
                          <small>{g.nodeId}</small>
                        </th>
                        <td>{g.role}</td>
                        <td>{g.runs}</td>
                        <td>
                          {percent(g.firstPassRate)}
                          <small>{g.decided} 个已判定</small>
                        </td>
                        <td>{g.medianDurationMs === null ? '—' : number(g.medianDurationMs / 1000, 1) + ' 秒'}</td>
                        <td>{number(g.averageTokens)}</td>
                        <td>
                          {number(g.averageCostUsd, 4)}
                          <small>{g.pricedRuns} 个有费用</small>
                        </td>
                        <td>{number(g.savedTokensEst)}</td>
                        <td>{number(g.averageRating, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            <p className="knowledge-empty">派活后会在这里列出 Run 的用量与验收结果。</p>
          )}
        </>
      )}
      <FreshSettings revision={revision} ui={ui} />
    </div>
  )
}

export function RunKnowledge({ task, runs, ui, revision }: { task: Task; runs: Run[]; ui: UI; revision: number }) {
  const current = runs.find((run) => run.line_id === task.line_id)
  type Context = { contextUsedTokens?: number | null; contextWindowTokens?: number | null }
  const live = current && ['queued', 'running', 'awaiting'].includes(current.status)
  const reported = useResource<{ usage: Context | null }>(live ? 'tasks/' + task.id + '/context' : '', revision)
  const usage: Context | null = live
    ? (reported?.data?.usage ?? null)
    : current?.usage_json
      ? JSON.parse(current.usage_json)
      : null
  const [topic, setTopic] = useState('')
  const [distill, setDistill] = useState(false)
  const used = usage?.contextUsedTokens,
    limit = usage?.contextWindowTokens
  const ratio = used != null && limit != null && limit > 0 ? used / limit : null
  return (
    <section className="run-knowledge">
      <h3>上下文水位</h3>
      <p aria-label="厂商实报的上下文用量">
        <strong>{usage?.contextUsedTokens == null ? '未知' : number(usage.contextUsedTokens)}</strong> /{' '}
        {usage?.contextWindowTokens == null ? '未知' : number(usage.contextWindowTokens)} token
      </p>
      {ratio !== null && (
        <div className="context-meter">
          <progress aria-label="上下文窗口占用" value={Math.min(1, Math.max(0, ratio))} max={1} />
          <span>{percent(ratio)}</span>
        </div>
      )}
      <div className="context-actions">
        {current?.status === 'completed' && (
          <button
            onClick={() =>
              ui.act(async () => {
                await host.request('tasks/' + task.id + '/fresh-resume', {})
              })
            }
          >
            带摘要新开
          </button>
        )}
        {task.project_id && task.status === 'done' && (
          <>
            <button onClick={() => setDistill(!distill)}>提炼到 Vault</button>
            {distill && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  ui.act(async () => {
                    await host.request('tasks/' + task.id + '/distill', { topic: topic || 'general' })
                    setDistill(false)
                  })
                }}
              >
                <label>
                  主题
                  <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="general" />
                </label>
                <button>开始提炼</button>
              </form>
            )}
          </>
        )}
      </div>
    </section>
  )
}

export function RateRun({ run, ui }: { run: Run & { rating?: number | null }; ui: UI }) {
  if (!['completed', 'failed'].includes(run.status)) return null
  return (
    <label className="rate-run">
      Run 评分
      <select
        value={run.rating ?? ''}
        onChange={(e) => {
          const rating = e.target.value ? Number(e.target.value) : null
          ui.act(async () => {
            await host.request('runs/' + run.id + '/rating', { rating }, 'PUT')
          })
        }}
      >
        <option value="">未评分</option>
        {[1, 2, 3, 4, 5].map((n) => (
          <option value={n} key={n}>
            {n} 分
          </option>
        ))}
      </select>
    </label>
  )
}

export function RoutingHint({ node, agent, model }: { node: string; agent: string; model: string }) {
  const stats = useResource<Stats>('stats?cached=1', 0)?.data
  const row = stats?.groups.find(
    (g) => g.nodeId === node && g.agent === agent && (!model || g.model === model) && g.role === 'implement',
  )
  if (!row) return null
  return (
    <p className="routing-hint">
      {row.model ?? '默认模型'} · {row.decided} 个已判定 · 一次通过率 {percent(row.firstPassRate)} · 平均{' '}
      {number(row.averageTokens)} token
    </p>
  )
}
