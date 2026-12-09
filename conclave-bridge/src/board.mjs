import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONCLAVE_URL } from './entry.mjs'
import { HttpError, httpUrl, isObject, MAX_JSON_BYTES, postJson, readJson } from './http.mjs'
import { makeChildDirectory, workspaceDirectory } from './paths.mjs'
import { TASK_PRIORITIES, TASK_STATUSES } from './store.mjs'

function text(value, name, max, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > max ||
      value.includes('\0') || !value.isWellFormed()) {
    throw new HttpError(400, `${name} must be ${allowEmpty ? 'a string' : 'a non-empty string'} of at most ${max} characters`)
  }
  return allowEmpty ? value : value.trim()
}

function choice(value, field, values) {
  if (!values.includes(value)) throw new HttpError(400, `${field} must be one of ${values.join(', ')}`)
  return value
}

function taskOrigin(task) {
  return {
    source: 'bridge://task', externalId: `bridge:task:${task.id}`,
    ...(task.external_url && { url: task.external_url }),
  }
}

async function writeEntry(dir, task, origin) {
  const conclave = await makeChildDirectory(dir, '.conclave')
  const inbox = await makeChildDirectory(conclave, 'inbox')
  const filename = `task-${task.id}.md`
  const entry = join(inbox, filename)
  const existing = await lstat(entry).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing && !existing.isFile()) throw new HttpError(403, 'Task entry must be a regular file')

  // The inbox scanner and the Entry request must share the same identity.
  const metadata = JSON.stringify({ title: task.title, origin, ...(task.agent && { agent: task.agent }) })
    .replace(/[\x7f-\x9f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const heading = task.title.replace(/\s*[\r\n]+\s*/g, ' ')
  const source = task.external_url ? `\nSource: <${task.external_url}>\n` : ''
  const scratch = join(inbox, `.${filename}.${randomUUID()}.tmp`)
  await writeFile(scratch, `---\n${metadata}\n---\n\n# ${heading}\n\n${task.description}\n${source}`, {
    encoding: 'utf8', flag: 'wx', mode: 0o600,
  }).catch(async (error) => {
    if (error.code !== 'EEXIST') await unlink(scratch).catch(() => {})
    throw error
  })
  try {
    await rename(scratch, entry)
  } catch (error) {
    await unlink(scratch).catch(() => {})
    throw error
  }
  return `.conclave/inbox/${filename}`
}

function isLineId(value) {
  return typeof value === 'string' && value.trim() && value.length <= 300 && value.isWellFormed() &&
    !value.includes('\0') && !value.startsWith('-')
}

function spawnConclave([program, ...args], { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 185_000, killSignal: 'SIGKILL',
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(0, 4096) })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || (signal ? `terminated by ${signal}` : `exited with status ${code}`)))
    })
  })
}

export function createBoard({
  store, workspaceRoots = [], conclaveUrl = DEFAULT_CONCLAVE_URL, conclaveToken,
  conclaveHome = join(homedir(), '.conclave'), runConclave = spawnConclave,
}) {
  const entryUrl = httpUrl(conclaveUrl, 'conclaveUrl')
  entryUrl.pathname = `${entryUrl.pathname.replace(/\/+$/, '')}/api/lines`
  entryUrl.search = entryUrl.hash = ''
  const dispatches = new Map()
  const feedback = new Set()

  function currentTask(task) {
    const current = task?.id && store.getTask(task.id)
    if (!current) throw new HttpError(404, 'Task not found')
    return current
  }

  function createTask(input) {
    if (!isObject(input)) throw new HttpError(400, 'Task must be an object')
    const {
      title, description = '', status = 'backlog', priority = 'medium', projectDir, nodeId = 'local', agent,
      permissionMode = 'ask', source = 'manual', externalId, externalUrl,
    } = input
    return store.createTask({
      title: text(title, 'title', 500),
      description: text(description, 'description', MAX_JSON_BYTES, true),
      status: choice(status, 'status', TASK_STATUSES),
      priority: choice(priority, 'priority', TASK_PRIORITIES),
      projectDir: workspaceDirectory(projectDir, workspaceRoots),
      nodeId: text(nodeId, 'nodeId', 200),
      agent: agent === undefined ? null : text(agent, 'agent', 200),
      permissionMode: text(permissionMode, 'permissionMode', 200),
      source: text(source, 'source', 80),
      externalId: externalId === undefined ? null : text(externalId, 'externalId', 1000),
      externalUrl: externalUrl === undefined ? null : httpUrl(externalUrl, 'externalUrl').href,
    })
  }

  async function dispatch(task) {
    try {
      const dir = workspaceDirectory(task.project_dir, workspaceRoots)
      const origin = taskOrigin(task)
      const entryFile = await writeEntry(dir, task, origin)
      const response = await postJson(entryUrl, {
        dir, entryFile, title: task.title, nodeId: task.node_id,
        ...(task.agent && { agent: task.agent }), permissionMode: task.permission_mode, origin, autoStart: true,
      }, { token: conclaveToken })
      if (!response.ok) {
        const payload = await readJson(response.body ?? [], 502).catch(() => null)
        const detail = payload?.message ?? payload?.error
        throw new Error(`Conclave Entry returned HTTP ${response.status}${typeof detail === 'string' ? `: ${detail.slice(0, 500)}` : ''}`)
      }
      const line = await readJson(response.body ?? [], 502)
      const lineId = line?.lineId ?? line?.id ?? line?.line?.id ?? line?.conversation?.id
      if (!isLineId(lineId)) throw new Error('Conclave Entry did not return a Line ID')
      const conversation = line.conversation
      if (line.deduplicated && conversation?.draftText !== undefined && !conversation.initialMessage && !conversation.sessionId) {
        throw new Error(`Conclave imported Line ${lineId} as an unsent draft. Check its routing and permissions in Conclave, send its first message, then retry dispatch.`)
      }
      const updated = store.attachTaskLine(task.id, lineId)
      if (updated.line_id !== lineId) throw new Error('This task is linked to a different Line')
      return { task: updated, lineId, duplicate: Boolean(line.deduplicated) }
    } catch (failure) {
      const message = failure.status === 403 ? failure.message : `Could not dispatch task: ${failure.message}`
      store.failTaskDispatch(task.id, message)
      throw new HttpError(failure.status === 403 ? 403 : 502, message)
    }
  }

  async function dispatchTask(task) {
    const current = currentTask(task)
    if (current.line_id) return { task: current, lineId: current.line_id, duplicate: true }
    const pending = dispatches.get(current.id)
    if (pending) return { ...await pending, duplicate: true }
    if (!['backlog', 'todo', 'in_progress'].includes(current.status)) {
      throw new HttpError(409, 'Move this task to Backlog or Todo before dispatching it')
    }
    const operation = dispatch(current)
    dispatches.set(current.id, operation)
    try {
      return await operation
    } finally {
      dispatches.delete(current.id)
    }
  }

  async function patchTask(task, patch) {
    const current = currentTask(task)
    if (!isObject(patch)) throw new HttpError(400, 'Task patch must be an object')
    const fields = {}
    if (Object.hasOwn(patch, 'title')) fields.title = text(patch.title, 'title', 500)
    if (Object.hasOwn(patch, 'description')) fields.description = text(patch.description, 'description', MAX_JSON_BYTES, true)
    if (Object.hasOwn(patch, 'priority')) fields.priority = choice(patch.priority, 'priority', TASK_PRIORITIES)
    if (Object.hasOwn(patch, 'status')) {
      const status = choice(patch.status, 'status', TASK_STATUSES)
      if (status === 'in_progress' && !current.line_id) {
        return (await dispatchTask(store.updateTask(current.id, fields))).task
      }
      fields.status = status
    }
    return store.updateTask(current.id, fields)
  }

  function onExit(payload) {
    const { lineId, origin, artifacts, location, timestamp } = payload
    if (!isLineId(lineId)) return
    const externalId = origin?.externalId
    const task = store.getTaskByLineId(lineId) ?? (typeof externalId === 'string' ? (
      externalId.startsWith('bridge:task:') ? store.getTask(externalId.slice('bridge:task:'.length)) :
        store.getTaskByExternalId(externalId)
    ) : undefined)
    if (!task || (task.line_id && task.line_id !== lineId) || ['done', 'archived'].includes(task.status)) return task

    const index = artifacts?.lineIndex
    const summaryPath = typeof index === 'string' && /^\.conclave\/lines\/[^/\\:\x00]+\.md$/.test(index) ? index : null
    const commit = location?.commits?.to
    const lastCommit = typeof commit === 'string' && commit ? commit : null
    const time = typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(timestamp) ? Date.parse(timestamp) : timestamp
    const occurredAt = Number.isSafeInteger(time) ? time : null
    return store.recordTaskExit({
      id: task.id, lineId, lastCommit, summaryPath, occurredAt,
      key: JSON.stringify([lineId, timestamp ?? lastCommit]),
    })
  }

  async function requestChanges(task, note) {
    const current = currentTask(task)
    const message = text(note, 'note', 16_000)
    if (!isLineId(current.line_id) || current.status !== 'in_review') {
      throw new HttpError(409, 'A dispatched task in review is required for feedback')
    }
    if (feedback.has(current.id)) throw new HttpError(409, 'Feedback is already being sent')
    const cwd = workspaceDirectory(current.project_dir, workspaceRoots)
    const marker = store.taskExitMarker(current.id)
    const env = { ...process.env, CONCLAVE_HOME: conclaveHome }
    for (const key of ['CONCLAVE_CONVERSATION_ID', 'CONCLAVE_PEER_TARGETS', 'CONCLAVE_BIN']) delete env[key]
    feedback.add(current.id)
    try {
      await runConclave(['conclave', 'send', current.line_id, '--', message], { cwd, env })
      return store.saveTaskFeedback(current.id, message, marker)
    } catch (failure) {
      throw new HttpError(502, `conclave send failed: ${failure.message}`)
    } finally {
      feedback.delete(current.id)
    }
  }

  return {
    createTask, patchTask, dispatchTask, onExit, requestChanges,
    approveTask: (task) => store.patchTaskStatus(currentTask(task).id, 'done'),
    archiveTask: (task) => store.patchTaskStatus(currentTask(task).id, 'archived'),
  }
}
