import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Icon } from './Icons'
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

type TaskNode = Node<
  {
    task: Child
    agent: string
    nodeLabel: string
    inspect: (id: string) => void
  },
  'task'
>

function TaskDiagramNode({ data }: NodeProps<TaskNode>) {
  const { task, agent, nodeLabel, inspect } = data
  const council: Council | null = JSON.parse(task.council_config_json ?? 'null')
  return (
    <>
      <Handle type="target" position={Position.Left} />
      <div className="dag-node-meta">
        <span className="dag-stage">
          <i />
          {task.stage == null ? null : `Stage ${task.stage} · `}
          {labels[task.status]}
        </span>
        <span className="dag-gate">{task.gate_mode === 'manual' ? '手动 Gate' : '自动'}</span>
      </div>
      <button className="title nodrag" onClick={() => inspect(task.id)}>
        {task.title}
      </button>
      <div className="dag-node-foot">
        {council ? (
          <>
            <span>Council · {council.mode === 'debate' ? 'Debate' : 'Relay'}</span>
            <span>{council.members.length} 位成员</span>
          </>
        ) : (
          <>
            <span title={nodeLabel}>{nodeLabel}</span>
            <span title={task.model ?? agent}>{task.model ?? agent}</span>
          </>
        )}
      </div>
      <Handle type="source" position={Position.Right} />
    </>
  )
}

const nodeTypes = { task: TaskDiagramNode }
const flowLabels = {
  'controls.ariaLabel': '画布缩放',
  'controls.zoomIn.ariaLabel': '放大画布',
  'controls.zoomOut.ariaLabel': '缩小画布',
  'controls.fitView.ariaLabel': '适应画布',
  'handle.ariaLabel': '节点连接点',
}

// Implicit stage edges and explicit dependencies both advance a node by one layer.
function layeredPositions(graph: Graph) {
  const predecessors = new Map(graph.tasks.map((t) => [t.id, new Set<string>()]))
  for (const edge of graph.edges) predecessors.get(edge.to_id)?.add(edge.from_id)
  const layers = new Map<string, number>()
  function layer(id: string): number {
    const known = layers.get(id)
    if (known !== undefined) return known
    let depth = 0
    for (const upstream of predecessors.get(id) ?? []) depth = Math.max(depth, layer(upstream) + 1)
    layers.set(id, depth)
    return depth
  }
  const columns = new Map<number, string[]>()
  for (const task of graph.tasks) {
    const index = layer(task.id)
    const ids = columns.get(index) ?? []
    ids.push(task.id)
    columns.set(index, ids)
  }
  const positions = new Map<string, { x: number; y: number }>()
  for (const [index, ids] of columns) {
    ids.forEach((id, row) => positions.set(id, { x: index * 296, y: (row - (ids.length - 1) / 2) * 156 }))
  }
  return positions
}

function CouncilEditor({ task, catalog, ui }: { task: Child; catalog: Catalog; ui: UI }) {
  const [config, setConfig] = useState<Council>(() =>
    task.council_config_json ? JSON.parse(task.council_config_json) : { mode: 'relay', rounds: 1, members: [] },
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
      <summary>
        Council 成员 <span className="dag-count">{config.members.length}</span>
      </summary>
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
              <Icon name="grip" />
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
                <Icon name="chevronUp" />
              </button>
              <button
                disabled={i === config.members.length - 1}
                aria-label={`成员 ${i + 1} 下移`}
                onClick={() => move(i, i + 1)}
              >
                <Icon name="chevronDown" />
              </button>
              <button onClick={() => setConfig({ ...config, members: config.members.filter((_, k) => k !== i) })}>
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
  close,
}: {
  task: Child
  graph: Graph
  catalog: Catalog
  ui: UI
  parentId: string
  close: () => void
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
  for (const id of ancestors) for (const edge of graph.edges) if (edge.to_id === id) ancestors.add(edge.from_id)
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
      <div className="node-editor-head">
        <span className={'dag-state stage-' + task.status}>
          <i />
          {labels[task.status]}
        </span>
        {['todo', 'backlog', 'blocked'].includes(task.status) && (
          <button
            className="dag-action"
            disabled={dependencies.some(
              (edge) => graph.tasks.find((n) => n.id === edge.from_id)?.status !== 'done',
            )}
            onClick={() =>
              ask(task.council_config_json && task.status === 'blocked' ? 'resume-council' : 'release')
            }
          >
            {task.council_config_json && task.status === 'blocked' ? '继续 Council' : 'Gate 放行'}
          </button>
        )}
        {task.status === 'in_review' && (
          <button className="dag-action" onClick={() => ask('approve')}>
            验收节点
          </button>
        )}
        <button className="icon-btn" aria-label="关闭节点设置" title="关闭节点设置" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <h2>{task.title}</h2>
      {task.error && <p role="alert">{task.error}</p>}
      <form onSubmit={save} className="dag-properties">
        <label>
          节点名称
          <input name="title" defaultValue={task.title} required />
        </label>
        <div className="dag-property-pair">
          <label>
            阶段
            <input name="stage" type="number" min="0" defaultValue={task.stage ?? ''} placeholder="无" />
          </label>
          <label>
            Gate
            <select name="gateMode" defaultValue={task.gate_mode}>
              <option value="auto">自动</option>
              <option value="manual">手动</option>
            </select>
          </label>
        </div>
        <button>保存节点</button>
      </form>
      <h3>前置依赖</h3>
      <ul className="dag-dependencies">
        {dependencies.map((e) => (
          <li key={e.from_id}>
            <span>{graph.tasks.find((n) => n.id === e.from_id)?.title}</span>
            {e.implicit ? (
              <small>阶段</small>
            ) : (
              <button
                className="icon-btn"
                aria-label="移除依赖"
                title="移除依赖"
                onClick={() =>
                  ui.act(async () => {
                    await host.request(`tasks/${parentId}/edges/${e.from_id}/${task.id}`, undefined, 'DELETE')
                  })
                }
              >
                <Icon name="close" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="dag-upstream">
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
      </div>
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
  const [nodes, setNodes, onNodesChange] = useNodesState<TaskNode>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [template, setTemplate] = useState('')
  const [selected, select] = useState('')
  const inspectedNodes = useMemo(
    () => nodes.map((node) => ({ ...node, selected: node.id === selected })),
    [nodes, selected],
  )
  const [canvas, setCanvas] = useState(true)
  const viewport = useRef<HTMLDivElement>(null)
  const [flow, setFlow] = useState<ReactFlowInstance<TaskNode, Edge> | null>(null)
  useEffect(() => {
    if (!canvas || !flow || !viewport.current) return
    const observer = new ResizeObserver(() => {
      void flow.fitView({ padding: 0.12, maxZoom: 1 })
    })
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [canvas, flow])
  const [arranging, setArranging] = useState(false)
  const [savingTemplate, setSavingTemplate] = useState(false)
  const templatePanel = useRef<HTMLDetailsElement>(null)
  const [title, setTitle] = useState('')
  const route = 'tasks/' + parent.id
  useEffect(() => {
    let live = true
    Promise.all([host.request<Graph>(route + '/dag'), host.request<{ templates: Template[] }>('dag/templates')])
      .then(([g, t]) => {
        if (!live) return
        setGraph(g)
        setTemplates(t.templates)
        setTemplate((old) => old || t.templates[0]?.id || '')
        const defaults = layeredPositions(g)
        setNodes(
          g.tasks.map((task) => ({
            id: task.id,
            type: 'task',
            data: {
              task,
              inspect: select,
              agent:
                catalog.agents.find((a) => a.id === task.agent && a.nodeId === task.node_id)?.label ??
                task.agent ??
                '默认 Agent',
              nodeLabel: catalog.nodes.find((n) => n.id === task.node_id)?.label ?? task.node_id,
            },
            position: {
              x: task.layout_x ?? defaults.get(task.id)?.x ?? 0,
              y: task.layout_y ?? defaults.get(task.id)?.y ?? 0,
            },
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
  }, [route, revision, catalog, setNodes])
  const edges: Edge[] = graph.edges.map((e) => ({
    id: e.from_id + '/' + e.to_id,
    source: e.from_id,
    target: e.to_id,
    className: [
      e.implicit ? 'stage-edge' : 'dependency-edge',
      graph.tasks.some((t) => t.id === e.to_id && t.status === 'in_progress') ? 'live-edge' : '',
    ].join(' '),
  }))
  const task = graph.tasks.find((t) => t.id === selected)
  function arrange() {
    const positions = layeredPositions(graph)
    setArranging(true)
    ui.act(async () => {
      try {
        const writes = graph.tasks.flatMap((node) => {
          const next = positions.get(node.id)
          if (!next || (next.x === node.layout_x && next.y === node.layout_y)) return []
          return [host.request('tasks/' + node.id, { layoutX: next.x, layoutY: next.y }, 'PATCH')]
        })
        const results = await Promise.allSettled(writes)
        const failure = results.find((result) => result.status === 'rejected')
        if (failure?.status === 'rejected') throw failure.reason
        setNodes((current) => current.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })))
        requestAnimationFrame(() => {
          void flow?.fitView({ padding: 0.12, maxZoom: 1 })
        })
      } finally {
        setArranging(false)
      }
    })
  }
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
      const result = await host.request<{ template: Template }>(
        'dag/templates' + (overwrite ? '/' + template : ''),
        { name: data.get('name'), definition },
        overwrite ? 'PATCH' : 'POST',
      )
      setTemplate(result.template.id)
      setSavingTemplate(false)
      if (templatePanel.current) templatePanel.current.open = false
    })
  }
  return (
    <section className="dag-page" aria-label="子任务与 DAG">
      <div className="dag-workspace">
        <div className="dag-stage-area">
          <nav className="dag-switch" aria-label="子任务视图">
            <button aria-pressed={!canvas} onClick={() => setCanvas(false)}>
              <Icon name="board" />
              子任务看板
            </button>
            <button aria-pressed={canvas} onClick={() => setCanvas(true)}>
              <Icon name="workflow" />
              DAG 画布
            </button>
          </nav>
          {canvas ? (
            <div ref={viewport} className="dag-canvas" aria-label="依赖图">
              <ReactFlow<TaskNode, Edge>
                nodeTypes={nodeTypes}
                ariaLabelConfig={flowLabels}
                minZoom={0.1}
                nodes={inspectedNodes}
                edges={edges}
                onInit={setFlow}
                fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
                onNodesChange={onNodesChange}
                onNodeClick={(_, n) => select(n.id)}
                onNodeDragStop={(_, n) =>
                  ui.act(async () => {
                    await host.request('tasks/' + n.id, { layoutX: n.position.x, layoutY: n.position.y }, 'PATCH')
                  })
                }
                onConnect={(edge) =>
                  ui.act(async () => {
                    await host.request(route + '/edges', { fromId: edge.source, toId: edge.target })
                  })
                }
                deleteKeyCode={null}
                fitView
              >
                <Background size={1.2} gap={20} />
                <Controls showInteractive={false} />
              </ReactFlow>
              {!nodes.length && (
                <div className="dag-empty">
                  <Icon name="workflow" />
                  <strong>还没有子任务</strong>
                  <span>添加节点，或应用一个 DAG 模板。</span>
                </div>
              )}
            </div>
          ) : (
            <div className="dag-board">
              {statuses.map((status) => {
                const children = graph.tasks.filter((n) => n.status === status)
                return (
                  <section className={'dag-lane stage-' + status} key={status}>
                    <h3>
                      <i />
                      {labels[status]}
                      <span className="dag-count">{children.length}</span>
                    </h3>
                    {children.map((n) => (
                      <button key={n.id} aria-pressed={selected === n.id} onClick={() => select(n.id)}>
                        <small>{n.stage == null ? '子任务' : `Stage ${n.stage}`}</small>
                        {n.title}
                      </button>
                    ))}
                  </section>
                )
              })}
            </div>
          )}
          <div className="dag-tools" aria-label="编排工具">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (!title.trim()) return
                ui.act(async () => {
                  const r = await host.request<{ task: Task }>('tasks', {
                    parentId: parent.id,
                    title: title.trim(),
                    projectDir: parent.project_dir,
                    nodeId: parent.node_id,
                    agent: parent.agent ?? undefined,
                  })
                  select(r.task.id)
                  setTitle('')
                })
              }}
            >
              <input
                aria-label="子任务名称"
                placeholder="子任务名称"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <button className="dag-action" disabled={!title.trim()}>
                <Icon name="plus" />
                添加节点
              </button>
            </form>
            <button disabled={!canvas || !graph.tasks.length || arranging} onClick={arrange}>
              <Icon name="layout" />
              自动排布
            </button>
            <details
              ref={templatePanel}
              className="dag-template-menu"
              onKeyDown={(e) => {
                if (e.key === 'Escape' && templatePanel.current) {
                  templatePanel.current.open = false
                  templatePanel.current.querySelector('summary')?.focus()
                }
              }}
            >
              <summary>
                <Icon name="layers" />
                模板
                <Icon name="chevronUp" />
              </summary>
              <div className="dag-template-panel">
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
                  title={graph.tasks.length ? '空白画布可应用模板' : undefined}
                  onClick={() =>
                    ui.act(async () => {
                      await host.request(route + '/apply-template', { templateId: template })
                      if (templatePanel.current) templatePanel.current.open = false
                    })
                  }
                >
                  应用模板
                </button>
                {!!graph.tasks.length && (
                  <button aria-expanded={savingTemplate} onClick={() => setSavingTemplate(!savingTemplate)}>
                    <Icon name="save" />
                    保存为模板
                  </button>
                )}
                {savingTemplate && (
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
                )}
              </div>
            </details>
          </div>
        </div>
        {task && (
          <NodeEditor
            key={task.id}
            parentId={parent.id}
            task={task}
            graph={graph}
            catalog={catalog}
            ui={ui}
            close={() => select('')}
          />
        )}
      </div>
    </section>
  )
}
