import { createHash, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { startAutopilot } from './autopilot.mjs'
import { createBoard } from './board.mjs'
import { discoverConclaveAgents, readConclaveUiUrl } from './conclave.mjs'
import { createCoreSync } from './core-sync.mjs'
import { createWorkbenchRoutes, createEventStream } from './workbench-routes.mjs'
import { prepareConfig } from './config.mjs'
import { normalizeGitHubIssue, normalizeWebhookEvent, parseFeedItems, submitIntake } from './entry.mjs'
import { dispatchExit } from './exit.mjs'
import { HttpError, isObject, MAX_JSON_BYTES, readJson } from './http.mjs'
import { localArtifact, workspaceDirectory } from './paths.mjs'
import { TASK_STATUSES } from './store.mjs'

export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 43600

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/board.mjs', ['board.mjs', 'text/javascript']],
  ['/board.css', ['board.css', 'text/css']],
])

async function serveAsset(response, [name, type]) {
  const body = await readFile(new URL(`../web/${name}`, import.meta.url))
  response.writeHead(200, {
    'Content-Type': `${type}; charset=utf-8`,
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-cache',
  })
  response.end(body)
}

function authenticate(request, token) {
  const header = request.headers.authorization
  const supplied = typeof header === 'string' && /^Bearer ([\x21-\x7e]+)$/i.exec(header)?.[1]
  const hash = (value) => createHash('sha256').update(value).digest()
  if (!token || !supplied || !timingSafeEqual(hash(token), hash(supplied))) {
    throw new HttpError(401, 'Bearer token required')
  }
}

function send(response, status, json) {
  const body = JSON.stringify(json)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(status === 401 && { 'WWW-Authenticate': 'Bearer' }),
    ...(status === 413 && { Connection: 'close' }),
  })
  response.end(body)
}

function requestJson(request) {
  if (Number(request.headers['content-length']) > MAX_JSON_BYTES) {
    throw new HttpError(413, 'JSON body exceeds 1 MiB')
  }
  return readJson(request.iterator({ destroyOnReturn: false }))
}

async function taskSummary(task, workspaceRoots) {
  if (!task.summary_path) return { summary: null }
  const dir = workspaceDirectory(task.project_dir, workspaceRoots)
  let file
  try {
    const path = await localArtifact(dir, task.summary_path)
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!(await file.stat()).isFile()) throw new Error('Expected a summary file')
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await file.read(buffer)
    return { summary: buffer.subarray(0, Math.min(bytesRead, 64 * 1024)).toString('utf8') }
  } catch {
    return { summary: null }
  } finally {
    await file?.close()
  }
}

async function intakeTask(event, status, board, store) {
  const externalId = `intake:${event.source}:${event.externalId}`
  const existing = store.getTaskByExternalId(externalId)
  if (existing) return { duplicate: true, task: existing }
  const task = await board.createTask({
    title: event.title, description: event.body, projectDir: event.dir, nodeId: event.nodeId,
    agent: event.agent, source: event.source, externalId, externalUrl: event.url, status,
  })
  return { duplicate: false, task }
}

export function createBridgeServer({ store, config = {}, runConclave, now, onError = console.error }) {
  if (!store) throw new Error('A Bridge store is required')
  const settings = prepareConfig(config)
  const { token, connectors, conclaveUrl, conclaveToken, exitTargets, workspaceRoots, autopilots } = settings
  const events = createEventStream()
  const core = createCoreSync({ ...settings, store, onChange: events.publish })
  const board = createBoard({ ...settings, store, runConclave, core })
  const workbench = createWorkbenchRoutes({ store, core, workspaceRoots })
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (request, response) => {
    try {
      const path = request.url.split('?', 1)[0]
      const method = request.method
      if (method === 'GET' && path === '/health') return send(response, 200, { ok: true })
      if (method === 'GET' && assets.has(path)) return await serveAsset(response, assets.get(path))

      if (method !== 'GET') response.once('finish', () => {
        if (response.statusCode < 300) events.publish()
      })
      if (method === 'GET' && path === '/api/events') {
        authenticate(request, token)
        return events.connect(response)
      }
      if (/^\/api\/(projects|inbox)(?:\/|$)/.test(path)) {
        authenticate(request, token)
        const result = await workbench({ path, method, query: new URLSearchParams(request.url.slice(path.length)), body: () => requestJson(request) })
        return send(response, method === 'POST' && path === '/api/projects' ? 201 : 200, result)
      }

      if (path === '/api/tasks' && (method === 'GET' || method === 'POST')) {
        authenticate(request, token)
        if (method === 'GET') {
          const status = new URLSearchParams(request.url.slice(path.length)).get('status') || undefined
          if (status && !TASK_STATUSES.includes(status)) throw new HttpError(400, 'Unknown task status')
          return send(response, 200, { tasks: store.listTasks(status) })
        }
        const input = await requestJson(request)
        if (!isObject(input)) throw new HttpError(400, 'Task must be an object')
        const { externalId, ...fields } = input
        if (fields.status !== undefined && !['backlog', 'todo'].includes(fields.status)) throw new HttpError(400, 'New tasks must be Backlog or Todo')
        const task = await board.createTask(fields)
        return send(response, 201, { task })
      }

      const taskRoute = /^\/api\/tasks\/([\w-]+)(?:\/(dispatch|feedback|send-fixes|review|runs|approve|archive|summary))?$/.exec(path)
      if (taskRoute) {
        const [, id, action] = taskRoute
        if (method !== (['runs', 'summary'].includes(action) ? 'GET' : action ? 'POST' : 'PATCH')) {
          throw new HttpError(404, 'Not found')
        }
        authenticate(request, token)
        const task = store.getTask(id)
        if (!task) throw new HttpError(404, 'Task not found')
        if (action === 'runs') return send(response, 200, { runs: store.listRuns(task.id) })
        if (action === 'dispatch') return send(response, 200, await board.dispatchTask(task))
        if (action === 'approve') return send(response, 200, { task: await board.approveTask(task) })
        if (action === 'archive') return send(response, 200, { task: await board.archiveTask(task) })
        if (action === 'summary') {
          const run = task.line_id && store.getRunByLineId(task.line_id)
          if (run && (run.node_id !== 'local' || run.workspace_path !== task.project_dir)) {
            const index = await core.request('lines.index', { id: run.line_id })
            return send(response, 200, { summary: index.content })
          }
          return send(response, 200, await taskSummary(task, workspaceRoots))
        }
        const input = await requestJson(request)
        if (!isObject(input)) throw new HttpError(400, 'Task update must be an object')
        if (action === 'review') return send(response, 200, await board.reviewTask(task, input))
        const updated = ['feedback', 'send-fixes'].includes(action) ? await board.requestChanges(task, input.note) : await board.patchTask(task, input)
        return send(response, 200, { task: updated })
      }

      if (method === 'GET' && path === '/api/conclave/agents') {
        authenticate(request, token)
        const [environment, uiUrl] = await Promise.all([
          discoverConclaveAgents(settings), readConclaveUiUrl(settings),
        ])
        return send(response, 200, { ...environment, workspaceRoots, conclaveUrl: uiUrl })
      }

      const intakeRoute = /^\/hooks\/intake\/([a-zA-Z0-9._-]+)$/.exec(path)
      if (method === 'POST' && intakeRoute) {
        const connector = connectors.get(intakeRoute[1])
        if (!connector) throw new HttpError(404, 'Intake connector not found')
        authenticate(request, connector.token)
        const payload = await requestJson(request)
        if (!isObject(payload)) throw new HttpError(400, 'Intake payload must be an object')
        const { kind, routing, taskStatus } = connector
        if (kind === 'rss') {
          if (typeof payload.xml !== 'string') throw new HttpError(400, 'RSS intake requires an xml string')
          const tasks = []
          for (const event of parseFeedItems(payload.xml, routing)) tasks.push(await intakeTask(event, taskStatus, board, store))
          return send(response, tasks.some(({ duplicate }) => !duplicate) ? 201 : 200, { tasks })
        }
        const { title, body, url, id, externalId } = payload
        const event = kind === 'github' ? normalizeGitHubIssue(payload, routing) :
          normalizeWebhookEvent({ title, body, url, id, externalId }, routing)
        if (taskStatus) {
          const result = await intakeTask(event, taskStatus, board, store)
          return send(response, result.duplicate ? 200 : 201, result)
        }
        const result = await submitIntake(event, { store, conclaveUrl, conclaveToken })
        const { status } = result.item
        return send(response, status === 'failed' ? 502 : status === 'pending' ? 202 : result.duplicate ? 200 : 201, result)
      }

      if (method === 'POST' && path === '/hooks/conclave/exit') {
        authenticate(request, token)
        const payload = await requestJson(request)
        const deliveries = await dispatchExit(payload, { store, targets: exitTargets, workspaceRoots })
        try {
          await board.onExit(payload)
        } catch (error) {
          onError(`Could not update task after Exit for ${payload.lineId}: ${error.message}`)
        }
        const statuses = deliveries.map(({ receipt }) => receipt.status)
        const status = statuses.includes('failed') ? 502 : statuses.includes('pending') ? 202 : 200
        return send(response, status, { deliveries })
      }

      if (method === 'GET' && (path === '/api/receipts' || path === '/api/intake')) {
        authenticate(request, token)
        return path === '/api/receipts' ? send(response, 200, { receipts: store.listReceipts() }) :
          send(response, 200, { intake: store.listIntake() })
      }
      throw new HttpError(404, 'Not found')
    } catch (error) {
      if (response.destroyed) return
      if (error instanceof HttpError) return send(response, error.status, { error: error.message })
      if (error.code?.toString().startsWith('CORE_') || Number.isInteger(error.code)) {
        return send(response, error.code === 'CORE_OFFLINE' ? 503 : 502, { error: error.message })
      }
      onError(error)
      send(response, 500, { error: 'Bridge could not complete the request' })
    }
  })
  let autopilot
  let wakeTimer
  server.once('listening', () => {
    core.start()
    wakeTimer = setInterval(() => {
      if (store.wakeSnoozed()) events.publish()
    }, 30_000)
    wakeTimer.unref()
    autopilot = startAutopilot({
      autopilots, board, store, now, onError: (error, job) => onError(`Autopilot ${job.id}: ${error.message}`),
    })
  })
  server.stopAutopilot = () => autopilot?.close()
  server.stopEvents = () => events.close()
  server.once('close', () => {
    clearInterval(wakeTimer)
    events.close()
    core.close()
  })
  server.once('close', server.stopAutopilot)
  return server
}
