import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Background, Controls, Position, ReactFlow, useNodesState, type Edge, type Node, type ReactFlowInstance } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { host } from './host'
import { labels, statuses, type Catalog, type Task, type UI } from './workbench'
import './dag.css'

interface Child extends Task {
  stage: number | null
  gate_mode: 'manual' | 'auto'
  layout_x: number | null
  layout_y: number | null
  council_config_json: string | null
}
interface Dependency {
  from_id: string
  to_id: string
  implicit: boolean
}
interface Graph {
  tasks: Child[]
  edges: Dependency[]
}
interface Template {
  id: string
  name: string
}
interface Member {
  agent: string
  nodeId: string
  model?: string
}
interface Council {
  mode: 'debate' | 'relay'
  rounds: number
  members: Member[]
}
interface Props {
  parent: Task
  revision: number
  catalog: Catalog
  ui: UI
}

function CouncilEditor({ task, catalog, ui }: { task: Child; catalog: Catalog; ui: UI }) {
  const [config, setConfig] = useState<Council>(() =>
    task.council_config_json
      ? JSON.parse(task.council_config_json)
      : { mode: 'relay', rounds: 1, members: [] },
  )
  const memberOptions = catalog.agents.map((agent) => ({ agent: agent.id, nodeId: agent.nodeId }))
  function move(from: number, to: number) {
    if (from < 0 || from >= config.members.length || to < 0 || to >= config.members.length) return
    const members = [...config.members]
    members.splice(to, 0, ...members.splice(from, 1))
    setConfig({ ...config, members })
  }
  function change(index: number, member: Member) {
    setConfig({ ...config, members: config.members.map((old, i) => (i === index ? member : old)) })
  }
  return (
    <details className="council-editor">
      <summary>Council 成员</summary>
      <label>
        协作模式
        <select
          value={config.mode}
          onChange={(e) => setConfig({ ...config, mode: e.target.value === 'debate' ? 'debate' : 'relay' })}
        >
          <option value="relay">Relay 接力</option>
          <option value="debate">Debate 讨论</option>
        </select>
      </label>
      {config.mode === 'debate' && (
        <label>
          轮数
          <input
            type="number"
            min="1"
            max="3"
            value={config.rounds}
            onChange={(e) => setConfig({ ...config, rounds: Number(e.target.value) })}
          />
        </label>
      )}
      <ol>
        {config.members.map((member, i) => (
          <li
            key={i}
            draggable
            onDragStart={(e) => e.dataTransfer.setData('application/x-council-index', String(i))}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const n = e.dataTransfer.getData('application/x-council-index')
              if (n) move(Number(n), i)
            }}
          >
            <button type="button" className="council-grip" draggable aria-label={`拖动成员 ${i + 1}`}>
              ☰
            </button>
            <label>
              成员 {i + 1}
              <select
                aria-label={`成员 ${i + 1}`}
                value={JSON.stringify([member.nodeId, member.agent])}
                onChange={(e) => {
                  const [nodeId, agent] = JSON.parse(e.target.value)
                  change(i, { ...member, nodeId, agent })
                }}
              >
                {[
                  member,
                  ...memberOptions.filter((m) => m.agent !== member.agent || m.nodeId !== member.nodeId),
                ].map((m) => {
                  const value = JSON.stringify([m.nodeId, m.agent])
                  return (
                    <option value={value} key={value}>
                      {m.nodeId} / {m.agent}
                    </option>
                  )
                })}
              </select>
            </label>
            <label>
              模型
              <input
                value={member.model ?? ''}
                onChange={(e) => change(i, { ...member, model: e.target.value || undefined })}
              />
            </label>
            <div className="actions">
              <button disabled={!i} aria-label={`成员 ${i + 1} 上移`} onClick={() => move(i, i - 1)}>
                ↑
              </button>
              <button
                disabled={i === config.members.length - 1}
                aria-label={`成员 ${i + 1} 下移`}
                onClick={() => move(i, i + 1)}
              >
                ↓
              </button>
              <button
                onClick={() => setConfig({ ...config, members: config.members.filter((_, k) => k !== i) })}
              >
                移除
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="actions">
        <button
          disabled={!memberOptions.length}
          onClick={() => setConfig({ ...config, members: [...config.members, memberOptions[0]] })}
        >
          添加成员
        </button>
        <button
          onClick={() =>
            ui.act(async () => {
              await host.request(
                'tasks/' + task.id,
                { councilConfig: config.members.length ? config : null },
                'PATCH',
              )
            })
          }
        >
          保存 Council
        </button>
      </div>
    </details>
  )
}

function NodeEditor({
  task,
  graph,
  catalog,
  ui,
  parentId,
}: {
  task: Child
  graph: Graph
  catalog: Catalog
  ui: UI
  parentId: string
}) {
  const route = 'tasks/' + task.id
  const [upstream, setUpstream] = useState('')
  const [target, setTarget] = useState(task.id)
  const [note, setNote] = useState('')
  const ask = (action: string, body = {}) =>
    ui.act(async () => {
      await host.request(route + '/' + action, body)
    })
  const dependencies = graph.edges.filter((edge) => edge.to_id === task.id)
  const ancestors = new Set([task.id])
  for (const id of ancestors)
    for (const edge of graph.edges) if (edge.to_id === id) ancestors.add(edge.from_id)
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    ui.act(async () => {
      await host.request(
        route,
        {
          title: data.get('title'),
          gateMode: data.get('gateMode'),
          stage: data.get('stage') === '' ? null : Number(data.get('stage')),
        },
        'PATCH',
      )
    })
  }
  return (
    <aside className="node-editor" aria-label="节点设置">
      <h2>{task.title}</h2>
      <span className="status" data-stage={task.status}>
        {labels[task.status]}
      </span>
      {task.error && <p role="alert">{task.error}</p>}
      <form onSubmit={save}>
        <label>
          节点名称
          <input name="title" defaultValue={task.title} required />
        </label>
        <label>
          阶段
          <input name="stage" type="number" min="0" defaultValue={task.stage ?? ''} />
        </label>
        <label>
          Gate
          <select name="gateMode" defaultValue={task.gate_mode}>
            <option value="auto">自动</option>
            <option value="manual">手动</option>
          </select>
        </label>
        <button>保存节点</button>
      </form>
      {['todo', 'backlog', 'blocked'].includes(task.status) && (
        <button
          onClick={() =>
            ask(task.council_config_json && task.status === 'blocked' ? 'resume-council' : 'release')
          }
        >
          {task.council_config_json && task.status === 'blocked' ? '继续 Council' : 'Gate 放行'}
        </button>
      )}
      {task.status === 'in_review' && <button onClick={() => ask('approve')}>验收节点</button>}
      <h3>前置依赖</h3>
      <ul>
        {dependencies.map((e) => (
          <li key={e.from_id}>
            {graph.tasks.find((n) => n.id === e.from_id)?.title}
            {e.implicit ? (
              ' · 阶段'
            ) : (
              <button
                onClick={() =>
                  ui.act(async () => {
                    await host.request(`tasks/${parentId}/edges/${e.from_id}/${task.id}`, undefined, 'DELETE')
                  })
                }
              >
                移除
              </button>
            )}
          </li>
        ))}
      </ul>
      <label>
        上游节点
        <select value={upstream} onChange={(e) => setUpstream(e.target.value)}>
          <option value="">选择上游</option>
          {graph.tasks
            .filter((n) => n.id !== task.id && !dependencies.some((e) => e.from_id === n.id))
            .map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
        </select>
      </label>
      <button
        disabled={!upstream}
        onClick={() =>
          ui.act(async () => {
            await host.request('tasks/' + parentId + '/edges', { fromId: upstream, toId: task.id })
            setUpstream('')
          })
        }
      >
        添加依赖
      </button>
      <details>
        <summary>定向返工</summary>
        <label>
          返工节点
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {graph.tasks
              .filter((n) => ancestors.has(n.id))
              .map((n) => (
                <option value={n.id} key={n.id}>
                  {n.title}
                </option>
              ))}
          </select>
        </label>
        <label>
          返工说明
          <textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button onClick={() => ask('rework', { targetId: target, note })}>开始返工</button>
      </details>
      <CouncilEditor key={task.id + task.council_config_json} task={task} catalog={catalog} ui={ui} />
    </aside>
  )
}

export function DagCanvas({ parent, revision, catalog, ui }: Props) {
  const [graph, setGraph] = useState<Graph>({ tasks: [], edges: [] })
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [template, setTemplate] = useState('')
  const [selected, select] = useState('')
  const [canvas, setCanvas] = useState(true)
  const viewport = useRef<HTMLDivElement>(null)
  const [flow, setFlow] = useState<ReactFlowInstance<Node, Edge> | null>(null)
  useEffect(() => {
    if (!canvas || !flow || !viewport.current) return
    const observer = new ResizeObserver(() => { void flow.fitView({ padding: 0.12, maxZoom: 1.25 }) })
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [canvas, flow])
  const [title, setTitle] = useState('')
  const route = 'tasks/' + parent.id
  useEffect(() => {
    let live = true
    Promise.all([
      host.request<Graph>(route + '/dag'),
      host.request<{ templates: Template[] }>('dag/templates'),
    ])
      .then(([g, t]) => {
        if (!live) return
        setGraph(g)
        setTemplates(t.templates)
        setTemplate((old) => old || t.templates[0]?.id || '')
        setNodes(
          g.tasks.map((task, i) => ({
            id: task.id,
            data: {
              label: (
                <>
                  <button className="title nodrag" onClick={() => select(task.id)}>{task.title}</button>
                  <small>
                    {labels[task.status]} · {task.gate_mode === 'manual' ? '手动 Gate' : '自动'}
                  </small>
                </>
              ),
            },
            position: {
              x: task.layout_x ?? (task.stage ?? i % 3) * 220,
              y: task.layout_y ?? Math.floor(i / 3) * 100,
            },
            sourcePosition: Position.Right,
            targetPosition: Position.Left,
            className: 'stage-' + task.status,
          })),
        )
      })
      .catch((error) => {
        if (live)
          ui.act(async () => {
            throw error
          })
      })
    return () => {
      live = false
    }
  }, [route, revision, setNodes])
  const edges: Edge[] = graph.edges.map((e) => ({
    id: e.from_id + '/' + e.to_id,
    source: e.from_id,
    target: e.to_id,
    className: e.implicit ? 'stage-edge' : 'dependency-edge',
  }))
  const task = graph.tasks.find((t) => t.id === selected)
  function saveTemplate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const indexes = new Map(graph.tasks.map((node, i) => [node.id, i]))
    const definition = {
      nodes: graph.tasks.map((node) => ({
        title: node.title,
        stage: node.stage,
        gateMode: node.gate_mode,
        layoutX: node.layout_x ?? undefined,
        layoutY: node.layout_y ?? undefined,
        councilConfig: JSON.parse(node.council_config_json ?? 'null'),
      })),
      edges: graph.edges
        .filter((edge) => !edge.implicit)
        .map((edge) => ({ from: indexes.get(edge.from_id), to: indexes.get(edge.to_id) })),
    }
    const overwrite = data.has('overwrite')
    ui.act(async () => {
      await host.request(
        'dag/templates' + (overwrite ? '/' + template : ''),
        { name: data.get('name'), definition },
        overwrite ? 'PATCH' : 'POST',
      )
    })
  }
  return (
    <section className="dag-page">
      <header>
        <h1>{parent.title}</h1>
        <nav className="tabs">
          <button aria-pressed={!canvas} onClick={() => setCanvas(false)}>
            子任务看板
          </button>
          <button aria-pressed={canvas} onClick={() => setCanvas(true)}>
            DAG 画布
          </button>
        </nav>
      </header>
      <div className="dag-tools">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            ui.act(async () => {
              const r = await host.request<{ task: Task }>('tasks', {
                parentId: parent.id,
                title,
                projectDir: parent.project_dir,
                nodeId: parent.node_id,
                agent: parent.agent ?? undefined,
              })
              select(r.task.id)
              setTitle('')
            })
          }}
        >
          <label>
            子任务名称
            <input required value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <button>添加节点</button>
        </form>
        <label>
          DAG 模板
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!template || !!graph.tasks.length}
          onClick={() =>
            ui.act(async () => {
              await host.request(route + '/apply-template', { templateId: template })
            })
          }
        >
          应用模板
        </button>
        {!!graph.tasks.length && (
          <details>
            <summary>保存为模板</summary>
            <form onSubmit={saveTemplate}>
              <label>
                模板名
                <input name="name" required />
              </label>
              <label className="check">
                <input name="overwrite" type="checkbox" />
                更新所选模板
              </label>
              <button>保存模板</button>
            </form>
          </details>
        )}
      </div>
      <div className="dag-workspace">
        {canvas ? (
          <div ref={viewport} className="dag-canvas" aria-label="依赖图">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onInit={setFlow}
              fitViewOptions={{ padding: 0.12, maxZoom: 1.25 }}
              onNodesChange={onNodesChange}
              onNodeClick={(_, n) => select(n.id)}
              onNodeDragStop={(_, n) =>
                ui.act(async () => {
                  await host.request(
                    'tasks/' + n.id,
                    { layoutX: n.position.x, layoutY: n.position.y },
                    'PATCH',
                  )
                })
              }
              onConnect={(edge) =>
                ui.act(async () => {
                  await host.request(route + '/edges', { fromId: edge.source, toId: edge.target })
                })
              }
              fitView
            >
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        ) : (
          <div className="board dag-board">
            {statuses.map((status) => (
              <section className="column" key={status}>
                <h3>{labels[status]}</h3>
                {graph.tasks
                  .filter((n) => n.status === status)
                  .map((n) => (
                    <button key={n.id} onClick={() => select(n.id)}>
                      {n.title}
                    </button>
                  ))}
              </section>
            ))}
          </div>
        )}
        {task && (
          <NodeEditor
            key={task.id}
            parentId={parent.id}
            task={task}
            graph={graph}
            catalog={catalog}
            ui={ui}
          />
        )}
      </div>
    </section>
  )
}
