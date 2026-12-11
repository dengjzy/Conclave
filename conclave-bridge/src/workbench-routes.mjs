import { HttpError, isObject } from './http.mjs'
import { workspaceDirectory } from './paths.mjs'

const actions = ['read', 'unread', 'snooze', 'archive', 'restore']
const views = ['inbox', 'snoozed', 'archived']

function projectFields(input, workspaceRoots) {
  if (!isObject(input)) throw new HttpError(400, 'Project must be an object')
  const fields = {}
  for (const [field, limit] of [['name', 500], ['nodeId', 200]]) {
    if (!Object.hasOwn(input, field)) continue
    if (typeof input[field] !== 'string' || !input[field].trim() || input[field].length > limit ||
        input[field].includes('\0')) throw new HttpError(400, `Invalid project ${field}`)
    fields[field] = input[field].trim()
  }
  if (Object.hasOwn(input, 'projectDir')) fields.projectDir = workspaceDirectory(input.projectDir, workspaceRoots)
  return fields
}

function snoozeTime(action, input) {
  if (action !== 'snooze') return undefined
  const until = input?.until ?? Date.now() + 30_000
  if (!Number.isSafeInteger(until) || until <= Date.now()) throw new HttpError(400, 'until must be a future epoch in milliseconds')
  return until
}

export function createWorkbenchRoutes({ store, core, workspaceRoots, knowledge }) {
  const responding = new Set()
  async function respond(event, input) {
    if (!isObject(input) || !['allow', 'allowForSession', 'deny'].includes(input.decision)) {
      throw new HttpError(400, 'A valid decision is required')
    }
    if (!['needs_approval', 'needs_question'].includes(event.kind)) throw new HttpError(409, 'Event has no pending request')
    const { request } = JSON.parse(event.payload_json)
    const run = store.getRun(event.run_id)
    if (!request?.requestId || !run?.line_id) throw new HttpError(409, 'Original request is unavailable')
    if (responding.has(event.id)) throw new HttpError(409, 'Response is already being sent')
    responding.add(event.id)
    try {
      const { decision, choice, answers, mode, message } = input
      await core.request('conversations.respond', { id: run.line_id, requestId: request.requestId, decision, choice, answers, mode, message })
      knowledge?.answered(event, input)
      return store.changeInbox(event.id, 'archive')
    } finally {
      responding.delete(event.id)
    }
  }

  return async ({ path, method, query, body }) => {
    if (path === '/api/projects') {
      if (method === 'GET') return { projects: store.listProjects() }
      if (method === 'POST') {
        const fields = projectFields(await body(), workspaceRoots)
        if (!fields.name || !fields.projectDir) throw new HttpError(400, 'Project name and directory are required')
        return { project: store.createProject(fields) }
      }
    }
    const projectId = /^\/api\/projects\/([\w-]+)$/.exec(path)?.[1]
    if (projectId) {
      const project = store.getProject(projectId)
      if (!project) throw new HttpError(404, 'Project not found')
      if (method === 'GET') return { project }
      if (method === 'PATCH') return { project: store.updateProject(projectId, projectFields(await body(), workspaceRoots)) }
      if (method === 'DELETE') {
        store.deleteProject(projectId)
        return { ok: true }
      }
    }
    if (path === '/api/inbox' && method === 'GET') {
      const view = query.get('view') ?? 'inbox'
      if (!views.includes(view)) throw new HttpError(400, 'Unknown Inbox view')
      return { events: store.listInbox(view) }
    }
    if (path === '/api/inbox/bulk' && method === 'POST') {
      const input = await body()
      if (!isObject(input) || !actions.includes(input.action) || !Array.isArray(input.ids) ||
          !input.ids.length || input.ids.length > 1000 || input.ids.some((id) => typeof id !== 'string')) {
        throw new HttpError(400, 'Bulk update requires event IDs and a valid action')
      }
      const ids = [...new Set(input.ids)]
      if (ids.some((id) => !store.getInbox(id))) throw new HttpError(404, 'Inbox event not found')
      store.bulkInbox(ids, input.action, snoozeTime(input.action, input))
      return { events: ids.map((id) => store.getInbox(id)) }
    }
    const inbox = /^\/api\/inbox\/([\w-]+)\/(read|unread|snooze|archive|restore|respond)$/.exec(path)
    if (inbox && method === 'POST') {
      const [, id, action] = inbox
      const event = store.getInbox(id)
      if (!event) throw new HttpError(404, 'Inbox event not found')
      if (action === 'respond') return { event: await respond(event, await body()) }
      const until = action === 'snooze' ? snoozeTime(action, await body()) : undefined
      return { event: store.changeInbox(id, action, until) }
    }
    throw new HttpError(404, 'Not found')
  }
}

export function createEventStream() {
  const clients = new Set()
  let sequence = 0
  function write(record) {
    for (const client of clients) {
      if (!client.write(record)) client.destroy()
    }
  }
  const heartbeat = setInterval(() => write(': heartbeat\n\n'), 20_000)
  heartbeat.unref()
  return {
    publish() {
      write(`id: ${++sequence}\ndata: {"type":"changed"}\n\n`)
    },
    connect(response) {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      })
      response.write(`id: ${sequence}\ndata: {"type":"ready"}\n\n`)
      clients.add(response)
      response.once('close', () => clients.delete(response))
    },
    close() {
      clearInterval(heartbeat)
      for (const client of clients) client.end()
      clients.clear()
    },
  }
}
