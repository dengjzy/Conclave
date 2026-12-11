import { advanceCouncil, councilConfig, readCheckpoint } from './council.mjs'
import { absoluteDirectory, localArtifact } from './paths.mjs'
import { HttpError, isObject } from './http.mjs'

export function taskGraph(tasks, explicitEdges) {
  const upstream = new Map(tasks.map(task => [task.id, new Set()]))
  const downstream = new Map(tasks.map(task => [task.id, new Set()]))
  const edges = []
  function connect(from, to, implicit) {
    if (!upstream.has(to) || !downstream.has(from)) throw new HttpError(400, 'Edges must connect children of the same parent')
    if (upstream.get(to).has(from)) return
    upstream.get(to).add(from)
    downstream.get(from).add(to)
    edges.push({ from_id: from, to_id: to, implicit })
  }
  for (const edge of explicitEdges) connect(edge.from_id, edge.to_id, false)
  const stages = new Map()
  for (const task of tasks) {
    if (task.stage == null) continue
    if (!stages.has(task.stage)) stages.set(task.stage, [])
    stages.get(task.stage).push(task.id)
  }
  let prior = []
  for (const stage of [...stages.keys()].sort((a, b) => a - b)) {
    const batch = stages.get(stage)
    for (const to of batch) for (const from of prior) connect(from, to, true)
    prior = batch
  }
  const visiting = new Set()
  const visited = new Set()
  function visit(id) {
    if (visiting.has(id)) throw new HttpError(400, 'Task dependencies must be acyclic')
    if (visited.has(id)) return
    visiting.add(id)
    for (const child of downstream.get(id)) visit(child)
    visiting.delete(id)
    visited.add(id)
  }
  for (const { id } of tasks) visit(id)
  return { edges, upstream, downstream }
}

export function dagFields(input) {
  const fields = {}
  if (input.gateMode !== undefined) {
    if (!['manual', 'auto'].includes(input.gateMode)) throw new HttpError(400, 'Invalid gate mode')
    fields.gate_mode = input.gateMode
  }
  if (input.stage !== undefined) {
    if (input.stage !== null && (!Number.isSafeInteger(input.stage) || input.stage < 0)) throw new HttpError(400, 'Invalid stage')
    fields.stage = input.stage
  }
  for (const [key, column] of [['layoutX', 'layout_x'], ['layoutY', 'layout_y']]) {
    if (input[key] === undefined) continue
    if (!Number.isFinite(input[key])) throw new HttpError(400, 'Invalid node position')
    fields[column] = input[key]
  }
  if (input.councilConfig !== undefined) fields.council_config_json = input.councilConfig == null ? null : JSON.stringify(councilConfig(input.councilConfig))
  return fields
}

export function createDag({ store, board, core, knowledge, maxConcurrentNodes = 2, onChange = () => {}, onError = console.error }) {
  if (!Number.isSafeInteger(maxConcurrentNodes) || maxConcurrentNodes < 1) throw new Error('maxConcurrentNodes must be a positive integer')
  const starting = new Set()
  let ticking, dirty = false, stopped = false
  function graph(parentId) {
    const tasks = store.childTasks(parentId)
    return { tasks, ...taskGraph(tasks, store.dagEdges(parentId)) }
  }
  function ready(parentId, taskId) {
    const g = graph(parentId)
    const required = g.upstream.get(taskId)
    if (!required) throw new HttpError(400, 'Invalid child task')
    return g.tasks.filter(task => required.has(task.id)).every(task => task.status === 'done')
  }
  function assertIdle(task) {
    if (task.status === 'in_progress' || starting.has(task.id)) throw new HttpError(409, 'A task is already running')
  }
  function setFields(task, fields, base = {}) {
    if (!Object.keys(fields).length) return store.updateTask(task.id, base)
    if (Object.keys(fields).some(key => !['layout_x','layout_y'].includes(key))) assertIdle(task)
    if (task.council_config_json && task.checkpoint_json && Object.hasOwn(fields, 'council_config_json')) {
      const checkpoint = readCheckpoint(task)
      const before = JSON.parse(task.council_config_json)
      const after = JSON.parse(fields.council_config_json)
      if (checkpoint.completed.length && (!after || before.mode !== after.mode || before.rounds !== after.rounds ||
          before.members.length !== after.members.length || checkpoint.completed.some((_, i) => {
            const index = i % before.members.length
            return JSON.stringify(before.members[index]) !== JSON.stringify(after.members[index])
          }))) throw new HttpError(409, 'Completed Council speakers are fixed for this run')
    }
    return store.dagTransaction(() => {
      store.updateTask(task.id, base)
      const updated = store.updateDagTask(task.id, fields)
      if (updated.parent_id) graph(updated.parent_id)
      return updated
    })
  }
  function edge(parentId, from, to, remove = false) {
    const g = graph(parentId)
    if (!g.upstream.has(from) || !g.upstream.has(to)) throw new HttpError(400, 'Edges must connect children of the same parent')
    assertIdle(store.getTask(to))
    if (remove) store.deleteEdge(from, to)
    else store.dagTransaction(() => {
      store.putEdge(from, to)
      graph(parentId)
    })
    return graph(parentId).edges
  }

  async function upstreamBrief(task, predecessors) {
    const references = []
    const sections = [task.title, task.description, task.feedback]
    for (const parent of predecessors) {
      const run = store.getRunByLineId(parent.line_id)
      if (!run) continue
      const index = await core.request('lines.index', { id: run.line_id })
      if (task.node_id === 'local' && run.node_id === 'local' && /^[a-zA-Z0-9-]+$/.test(index.slug ?? '')) {
        const dir = await absoluteDirectory(run.workspace_path, 'Upstream worktree')
        for (const relative of [`.conclave/lines/${index.slug}.md`, `.conclave/outputs/${index.slug}`]) {
          try { references.push(await localArtifact(dir, relative)) }
          catch (error) { if (error.code !== 'ENOENT') throw error }
        }
      }
      sections.push(`Upstream: ${parent.title}\nLine: ${index.indexPath}\nOutputs: ${index.outputsDir}\n${index.content}`)
    }
    return { brief: sections.filter(Boolean).join('\n\n').slice(0, 95_000), references }
  }

  async function advance(task, predecessors) {
    starting.add(task.id)
    try {
      const { brief, references } = await upstreamBrief(task, predecessors)
      if (task.council_config_json) {
        if (await advanceCouncil(task, { store, core, board, brief, references })) onChange()
      } else {
        const resumed = task.rework_line_id && await knowledge?.fresh.open({ ...task, line_id: task.rework_line_id }, 'rework', brief, references)
        if (!resumed) await board.dispatchTask(task, { options: { useWorktree: true }, prompt: brief, upstreamReferences: references, newRun: true,
          externalId: `bridge:dag:${task.id}:${task.generation}` })
        if (task.rework_line_id) store.clearRework(task.id)
        onChange()
      }
    } catch (failure) {
      if (stopped) return
      store.dagTransaction(() => {
        store.updateDagTask(task.id, { status: 'blocked', error: failure.message })
        const checkpoint = readCheckpoint(task)
        // A launched speaker already owns a failure alert from Core sync.
        if (!checkpoint.pending || store.getRun(checkpoint.pending)?.status !== 'failed') {
          store.addInbox({ key: `dag:${task.id}:${task.generation}:failed:${checkpoint.attempt}`, kind: 'run_failed',
            taskId: task.id, title: task.title, payload: { error: failure.message, generation: task.generation } })
        }
      })
      onChange()
    } finally {
      starting.delete(task.id)
    }
  }

  async function pass() {
    const tasks = store.listTasks().filter(task => task.parent_id != null || task.council_config_json != null)
    let slots = maxConcurrentNodes - tasks.filter(task => task.status === 'in_progress').length
    for (const parentId of new Set(tasks.map(task => task.parent_id))) {
      const independent = parentId == null ? tasks.filter(task => task.parent_id == null) : []
      const g = parentId == null ? { tasks: independent, ...taskGraph(independent.map(task => ({ ...task, stage: null })), []) } : graph(parentId)
      for (const task of g.tasks) {
        const predecessors = g.tasks.filter(node => g.upstream.get(task.id).has(node.id))
        if (task.council_config_json && task.status === 'in_progress') {
          const checkpoint = readCheckpoint(task)
          const run = checkpoint.pending && store.getRun(checkpoint.pending)
          if (!run || ['completed','failed'].includes(run.status)) await advance(task, predecessors)
          continue
        }
        if (!['todo', 'backlog'].includes(task.status) || predecessors.some(node => node.status !== 'done')) continue
        if ((task.gate_mode === 'manual' || task.status === 'backlog') && !task.gate_released) {
          const key = `unblocked:${task.id}:${task.generation}`
          if (!store.inboxByKey(key)) {
            store.addInbox({ key, kind: 'unblocked', taskId: task.id, title: task.title, payload: { parentId } })
            onChange()
          }
        } else if (slots > 0) {
          slots--
          await advance(task, predecessors)
        }
      }
    }
  }

  function schedule() {
    if (stopped) return
    dirty = true
    if (!ticking) ticking = Promise.resolve().then(async () => {
      while (!stopped && dirty) { dirty = false; await pass() }
    }).catch(onError).finally(() => { ticking = undefined; if (dirty && !stopped) schedule() })
    return ticking
  }

  function release(task, retryFields = {}) {
    if ((!task.parent_id && !task.council_config_json) || !['todo','backlog','blocked'].includes(task.status)) throw new HttpError(409, 'No releasable gate')
    if (task.parent_id && !ready(task.parent_id, task.id)) throw new HttpError(409, 'Complete upstream tasks first')
    assertIdle(task)
    const checkpoint = readCheckpoint(task)
    if (checkpoint.pending && store.getRun(checkpoint.pending)?.status === 'failed') {
      checkpoint.attempt++
      checkpoint.pending = null
    }
    const updated = store.dagTransaction(() => {
      const event = store.inboxByKey(`unblocked:${task.id}:${task.generation}`)
      if (event) store.changeInbox(event.id, 'archive')
      return store.updateDagTask(task.id, { ...retryFields, gate_released: 1, status: 'todo', error: null,
        ...(task.council_config_json && { checkpoint_json: JSON.stringify(checkpoint) }) })
    })
    schedule()
    return updated
  }

  async function retry(task, run, event) {
    if (task.status !== 'blocked') throw new HttpError(409, 'This task is no longer blocked')
    if (task.council_config_json) {
      const checkpoint = readCheckpoint(task)
      if (run && checkpoint.pending !== run.id) throw new HttpError(409, 'This speaker has already been superseded')
    } else if (run && run.line_id !== task.line_id) {
      throw new HttpError(409, 'This task has a later implementation')
    }
    if (!run && !event.event_key.startsWith('dag:' + task.id + ':' + task.generation + ':failed:')) {
      throw new HttpError(409, 'This gate failure has been superseded')
    }
    const fields = !task.council_config_json && run ? { generation: task.generation + 1, line_id: null } : {}
    release(task, fields)
    await schedule()
    const updated = store.getTask(task.id)
    if (updated.status === 'blocked') throw new HttpError(409, updated.error || 'The retry is still blocked')
    return updated
  }

  function rework(task, input) {
    const parentId = task.parent_id ?? task.id
    const g = graph(parentId)
    const target = input.targetId ?? task.id
    if (!g.downstream.has(target)) throw new HttpError(400, 'Rework target must belong to this DAG')
    if (input.note != null && (typeof input.note !== 'string' || input.note.length > 16000)) throw new HttpError(400, 'Invalid rework note')
    const affected = new Set([target])
    for (const id of affected) for (const child of g.downstream.get(id)) affected.add(child)
    if (task.parent_id && !affected.has(task.id)) throw new HttpError(400, 'Rework target must be upstream of this task')
    store.dagTransaction(() => {
      for (const id of affected) {
        const node = store.getTask(id)
        assertIdle(node)
        if (id === target) { store.noteRework?.(node); knowledge?.changes(node) }
        store.updateDagTask(id, { generation: node.generation + 1, status: 'todo', gate_released: Number(id === target),
          checkpoint_json: null, line_id: null, error: null, summary_path: null, last_commit: null,
          feedback: id === target ? input.note ?? null : null })
      }
    })
    schedule()
    return [...affected]
  }

  return { graph, edge, setFields, ready, release, retry, rework, schedule, async close() { stopped = true; await ticking } }
}

export function validateTemplate(input) {
  if (!isObject(input) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200) throw new HttpError(400, 'Template name is required')
  const { nodes, edges = [] } = input.definition ?? {}
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 100 || !Array.isArray(edges)) throw new HttpError(400, 'Template requires 1–100 nodes and an edge list')
  const tasks = nodes.map((node, id) => {
    if (!isObject(node) || typeof node.title !== 'string' || !node.title.trim()) throw new HttpError(400, 'Every template node needs a title')
    return { id, ...dagFields(node) }
  })
  taskGraph(tasks, edges.map(edge => ({ from_id: edge?.from, to_id: edge?.to })))
  return { nodes, edges }
}
