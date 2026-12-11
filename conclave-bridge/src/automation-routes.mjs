import { randomUUID } from 'node:crypto'
import { validateJob } from './autopilot.mjs'
import { HttpError, isObject } from './http.mjs'

export async function automationRoute(
  { path, method, body },
  { store, autopilot, external, channels, workspaceRoots },
) {
  const send = /^\/api\/channels\/([\w.-]+)\/send$/.exec(path)
  if (send && method === 'POST') return channels.send(send[1], (await body())?.text)
  const project = /^\/api\/projects\/([\w-]+)\/external-sync(\/poll)?$/.exec(path)
  if (project && method === 'POST') {
    if (!store.getProject(project[1])) throw new HttpError(404, 'Project not found')
    if (project[2]) return { imported: await external.poll(project[1]) }
    const input = await body()
    if (typeof input?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be boolean')
    store.setExternalSync(project[1], input.enabled, Date.now())
    return { project: store.getProject(project[1]) }
  }
  if (path === '/api/autopilots') {
    if (method === 'GET') return { autopilots: store.listAutopilots() }
    if (method === 'POST') {
      const input = await body()
      if (!isObject(input)) throw new HttpError(400, 'Expected an Autopilot')
      const job = validateJob({ ...input, id: input.id ?? randomUUID() }, workspaceRoots)
      if (store.getAutopilot(job.id)) throw new HttpError(409, 'Autopilot already exists')
      return { autopilot: store.saveAutopilot(job) }
    }
  }
  const route = /^\/api\/autopilots\/([\w.-]+)(\/run)?$/.exec(path)
  if (route) {
    const job = store.getAutopilot(route[1])
    if (!job) throw new HttpError(404, 'Autopilot not found')
    if (route[2] && method === 'POST') {
      const run = await autopilot.runNow(job.id)
      return { result: { status: run.status, lineId: run.line_id, taskId: run.task_id, error: run.error } }
    }
    if (!route[2] && method === 'DELETE') {
      store.deleteAutopilot(job.id)
      return { ok: true }
    }
    if (!route[2] && method === 'PATCH') {
      const patch = await body()
      if (!isObject(patch)) throw new HttpError(400, 'Expected an Autopilot patch')
      return { autopilot: store.saveAutopilot(validateJob({ ...job, ...patch, id: job.id }, workspaceRoots)) }
    }
  }
  throw new HttpError(404, 'Not found')
}
