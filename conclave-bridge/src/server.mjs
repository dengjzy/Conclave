import { createHash, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { createServer } from 'node:http'
import { automationRoute } from './automation-routes.mjs'
import { startExternalSync } from './external-sync.mjs'
import { verifyGithubWebhook } from './channels/github.mjs'
import { channelRegistry } from './channels/registry.mjs'
import { startAutopilot } from './autopilot.mjs'
import { createDag, dagFields } from './dag.mjs'
import { dagRequest } from './dag-routes.mjs'
import { createBoard } from './board.mjs'
import { discoverConclaveAgents, readConclaveUiUrl } from './conclave.mjs'
import { createCoreSync } from './core-sync.mjs'
import { createWorkbenchRoutes, createEventStream } from './workbench-routes.mjs'
import { createProjectKnowledge } from './project-knowledge.mjs'
import { prepareConfig } from './config.mjs'
import { normalizeGitHubIssue, normalizeWebhookEvent, parseFeedItems, submitIntake } from './entry.mjs'
import { dispatchExit } from './exit.mjs'
import { HttpError, isObject, MAX_JSON_BYTES, readBytes, readJson, decodeJson } from './http.mjs'
import { localArtifact, workspaceDirectory } from './paths.mjs'
import { createWithAgent } from './task-draft.mjs'
import { serveWorkbench } from './web-assets.mjs'
import { TASK_STATUSES } from './store.mjs'

export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 43600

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
  const channels = channelRegistry(settings.channels, workspaceRoots)
  const events = createEventStream()
  let dag
  function changed() {
    events.publish()
    dag?.schedule()
    void knowledge.reconcile()
  }
  const core = createCoreSync({ ...settings, store, onChange: changed })
  const board = createBoard({ ...settings, store, runConclave, core })
  const knowledge = createProjectKnowledge({ store, core, board, settings, onError, onChange: events.publish })
  board.setKnowledge(knowledge)
  dag = createDag({ store, board, core, knowledge, maxConcurrentNodes: config.maxConcurrentNodes, onChange: events.publish, onError })
  const workbench = createWorkbenchRoutes({ store, core, workspaceRoots, knowledge, board, dag })
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (request, response) => {
    try {
      const path = request.url.split('?', 1)[0]
      const method = request.method
      if (method === 'GET' && path === '/health') return send(response, 200, { ok: true })
      if (method === 'GET' && await serveWorkbench(path, response)) return

      if (method !== 'GET') response.once('finish', () => {
        if (response.statusCode < 300) changed()
      })
      if (method === 'GET' && path === '/api/events') {
        authenticate(request, token)
        return events.connect(response)
      }
      if (/^\/api\/(?:stats$|fresh-resume\/settings$|projects\/[\w-]+\/vault(?:\/memory)?$|tasks\/[\w-]+\/(?:fresh-resume|distill|context)$|runs\/[\w-]+\/rating$)/.test(path)) {
        authenticate(request, token)
        return send(response, 200, await knowledge.route({ path, method, query: new URLSearchParams(request.url.slice(path.length)), body: () => requestJson(request),
          memoryToken: request.headers['x-vault-memory-token'] }))
      }
      if (/^\/api\/(?:autopilots(?:\/|$)|channels\/|projects\/[\w-]+\/external-sync(?:\/|$))/.test(path)) {
        authenticate(request, token)
        const result = await automationRoute({path, method, body: () => requestJson(request)},
          {store, autopilot, external, channels, workspaceRoots})
        return send(response, path === '/api/autopilots' && method === 'POST' ? 201 : 200, result)
      }
      const channel = /^\/hooks\/channels\/([\w.-]+)$/.exec(path)
      if (channel && method === 'POST') {
        const raw = await readBytes(request.iterator({destroyOnReturn:false}))
        return send(response, 200, await channels.receive(channel[1], request.headers, raw, board))
      }
      if (/^\/api\/(projects|inbox)(?:\/|$)/.test(path)) {
        authenticate(request, token)
        const result = await workbench({ path, method, query: new URLSearchParams(request.url.slice(path.length)), body: () => requestJson(request) })
        return send(response, method === 'POST' && path === '/api/projects' ? 201 : 200, result)
      }

      if (path.startsWith('/api/dag/') || /^\/api\/tasks\/[\w-]+\/(dag|edges|release|rework|resume-council|apply-template)(?:\/|$)/.test(path)) {
        authenticate(request, token)
        const result = await dagRequest({ path, method, body: () => requestJson(request), store, board, dag })
        return send(response, 200, result)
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

      if (method === 'POST' && path === '/api/tasks/create-with-agent') {
        authenticate(request, token)
        return send(response, 201, await createWithAgent({ input: await requestJson(request), board, core, store, workspaceRoots }))
      }

      const reviewResult = /^\/api\/tasks\/([\w-]+)\/runs\/([\w-]+)\/review-summary$/.exec(path)
      if (method === 'GET' && reviewResult) {
        authenticate(request, token)
        const [, taskId, runId] = reviewResult
        const run = store.getRun(runId)
        if (!run || run.task_id !== taskId || run.role !== 'review') throw new HttpError(404, 'Review Run not found')
        const messages = await core.request('conversations.messages', { id: run.line_id })
        const reply = messages.findLast(message => message.role === 'assistant' && message.complete)
        return send(response, 200, { summary: reply?.text ?? null })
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
        if ((task.parent_id || task.council_config_json) && action === 'dispatch') return send(response, 200, { task: dag.release(task) })
        if ((task.parent_id || task.council_config_json) && action === 'approve' && task.status !== 'in_review') throw new HttpError(409, 'Complete this run before approval')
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
        if (!action && (task.parent_id || task.council_config_json || input.councilConfig)) {
          if (input.status === 'in_progress') return send(response, 200, { task: dag.release(task) })
          if (input.status === 'done' && task.status !== 'in_review') throw new HttpError(409, 'Complete this run before approval')
          const fields = dagFields(input)
          const updated = await board.patchTask(task, input, (_, base) => dag.setFields(task, fields, base))
          return send(response, 200, { task: updated })
        }
        if (action === 'review') return send(response, 200, await board.reviewTask(task, input))
        const updated = ['feedback', 'send-fixes'].includes(action) ? await board.requestChanges(task, input.note, action) : await board.patchTask(task, input)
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
        let payload
        if (connector.kind === 'github' && connector.webhookSecret) {
          const raw = await readBytes(request.iterator({destroyOnReturn:false}))
          verifyGithubWebhook(connector.webhookSecret, request.headers['x-hub-signature-256'], raw)
          payload = decodeJson(raw)
        } else {
          authenticate(request, connector.token)
          payload = await requestJson(request)
        }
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
  let autopilot, external
  let wakeTimer
  server.once('listening', () => {
    core.start()
    void knowledge.reconcile()
    dag.schedule()
    wakeTimer = setInterval(() => {
      void knowledge.reconcile()
      if (store.wakeSnoozed()) events.publish()
    }, 30_000)
    wakeTimer.unref()
    external = startExternalSync({store, board, core, onChange: changed, onError})
    autopilot = startAutopilot({
      autopilots, board, store, core, workspaceRoots, now, onChange: changed, onError: (error, job) => onError(`Autopilot ${job.id}: ${error.message}`),
    })
  })
  server.stopAutopilot = () => Promise.all([autopilot?.close(), external?.close(), dag.close(), knowledge.close()])
  server.stopEvents = () => events.close()
  server.once('close', () => {
    clearInterval(wakeTimer)
    events.close()
    core.close()
  })
  server.once('close', server.stopAutopilot)
  return server
}
