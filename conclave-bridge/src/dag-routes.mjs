import { validateTemplate } from './dag.mjs'
import { HttpError, isObject } from './http.mjs'

export async function dagRequest({ path, method, body, store, board, dag }) {
  const templates = /^\/api\/dag\/templates(?:\/([\w-]+))?$/.exec(path)
  if (templates) {
    const id = templates[1]
    if (id && !store.getTemplate(id)) throw new HttpError(404, 'Template not found')
    if (method === 'GET')
      return id ? { template: store.getTemplate(id) } : { templates: store.listTemplates() }
    if ((!id && method === 'POST') || (id && method === 'PATCH')) {
      const input = await body()
      const existing = id && store.getTemplate(id)
      const data = {
        name: existing?.name,
        definition: existing && JSON.parse(existing.definition_json),
        ...input,
      }
      return { template: store.saveTemplate(data.name, validateTemplate(data), id) }
    }
  }
  const parts =
    /^\/api\/tasks\/([\w-]+)\/(dag|edges|apply-template|release|rework|resume-council)(?:\/([\w-]+)\/([\w-]+))?$/.exec(
      path,
    )
  if (!parts) throw new HttpError(404, 'Not found')
  const [, id, action, fromId, toId] = parts
  const task = store.getTask(id)
  if (!task) throw new HttpError(404, 'Task not found')
  if (action === 'dag' && method === 'GET') {
    const { tasks, edges } = dag.graph(id)
    return { tasks, edges }
  }
  if (action === 'edges' && fromId && method === 'DELETE') return { edges: dag.edge(id, fromId, toId, true) }
  if (method !== 'POST') throw new HttpError(404, 'Not found')
  if (action === 'release' || action === 'resume-council') {
    if (action === 'resume-council' && !task.council_config_json)
      throw new HttpError(409, 'Task has no Council')
    return { task: dag.release(task) }
  }
  const input = await body()
  if (!isObject(input)) throw new HttpError(400, 'Expected an object')
  if (action === 'rework') return { affected: dag.rework(task, input) }
  if (action === 'edges') return { edges: dag.edge(id, input.fromId, input.toId) }
  if (action === 'apply-template') {
    const template = store.getTemplate(input.templateId)
    if (!template) throw new HttpError(404, 'Template not found')
    if (store.childTasks(id).length) throw new HttpError(409, 'Apply templates to an empty parent')
    const definition = JSON.parse(template.definition_json)
    store.dagTransaction(() => {
      const children = definition.nodes.map((node) =>
        board.createTask({
          ...node,
          parentId: id,
          projectId: task.project_id ?? undefined,
          projectDir: task.project_dir,
          nodeId: node.nodeId ?? task.node_id,
          agent: node.agent ?? task.agent ?? undefined,
          permissionMode: task.permission_mode,
          status: 'todo',
        }),
      )
      for (const { from, to } of definition.edges) store.putEdge(children[from].id, children[to].id)
      dag.graph(id)
    })
    const { tasks, edges } = dag.graph(id)
    return { tasks, edges }
  }
  throw new HttpError(404, 'Not found')
}
