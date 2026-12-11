import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { dagFields } from './dag.mjs'
import { resolveCoreConnection } from './conclave.mjs'
import { DEFAULT_CONCLAVE_URL } from './entry.mjs'
import { HttpError, httpUrl, isObject, MAX_JSON_BYTES, postJson, readJson } from './http.mjs'
import { makeChildDirectory, workspaceDirectory, workspaceReference } from './paths.mjs'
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

function taskOrigin(task, externalId = `bridge:task:${task.id}`) {
  return {
    source: 'bridge://task', externalId,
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

function routingOptions(input) {
  const fields = {}
  for (const key of ['model', 'effort', 'agent', 'nodeId', 'permissionMode']) {
    if (input[key] !== undefined) fields[key] = text(input[key], key, 200)
  }
  for (const key of ['useWorktree', 'peerCliEnabled']) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'boolean') throw new HttpError(400, `${key} must be boolean`)
      fields[key] = input[key]
    }
  }
  if (input.branch !== undefined) {
    fields.branch = text(input.branch, 'branch', 500)
    if (!/^(?:HEAD|refs\/(?:heads|remotes)\/\S+)$/.test(fields.branch)) throw new HttpError(400, 'Invalid branch ref')
  }
  if (input.referencePaths !== undefined) {
    if (!Array.isArray(input.referencePaths) || input.referencePaths.length > 100 ||
        input.referencePaths.some((path) => typeof path !== 'string' || !isAbsolute(path) ||
          path.includes('\0') || path.split(/[/\\]/).includes('..'))) {
      throw new HttpError(400, 'referencePaths must contain absolute paths without traversal')
    }
    fields.referencePaths = [...new Set(input.referencePaths)]
  }
  return fields
}

export function createBoard({
  store, workspaceRoots = [], conclaveUrl = DEFAULT_CONCLAVE_URL, conclaveToken,
  conclaveHome = join(homedir(), '.conclave'), explicitConclaveUrl, runConclave = spawnConclave, core,
}) {
  let knowledge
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
    const dir = projectDir == null ? undefined : workspaceDirectory(projectDir, workspaceRoots)
    const project = input.projectId == null
      ? (dir && store.listProjects().find(row => row.node_id === nodeId && row.project_dir === dir))
      : store.getProject(text(input.projectId, 'projectId', 200))
    if (input.projectId != null && !project) throw new HttpError(404, 'Project not found')
    if (project && dir && dir !== project.project_dir) {
      throw new HttpError(400, 'Task directory must match its selected project')
    }
    const extra = dagFields(input)
    const parent = input.parentId && store.getTask(text(input.parentId, 'parentId', 200))
    if (input.parentId && !parent) throw new HttpError(404, 'Parent task not found')
    if (parent) {
      extra.parent_id = parent.id
      if (extra.layout_x == null && extra.layout_y == null) {
        const siblings = store.childTasks(parent.id)
        extra.layout_x = siblings.length % 3 * 220
        extra.layout_y = siblings.length ? Math.max(...siblings.map(node => node.layout_y ?? 0)) + 100 : 0
      }
    }
    const created = store.createTask({
      ...routingOptions(input),
      projectId: project?.id ?? parent?.project_id,
      kind: text(input.kind ?? 'task', 'kind', 80),
      gateMode: choice(input.gateMode ?? 'manual', 'gateMode', ['manual', 'auto']),
      title: text(title, 'title', 500),
      description: text(description, 'description', MAX_JSON_BYTES, true),
      status: choice(status, 'status', TASK_STATUSES),
      priority: choice(priority, 'priority', TASK_PRIORITIES),
      projectDir: workspaceDirectory(dir ?? project?.project_dir ?? parent?.project_dir, workspaceRoots),
      nodeId: text(input.nodeId ?? project?.node_id ?? nodeId, 'nodeId', 200),
      agent: agent === undefined ? null : text(agent, 'agent', 200),
      permissionMode: text(permissionMode, 'permissionMode', 200),
      source: text(source, 'source', 80),
      externalId: externalId === undefined ? null : text(externalId, 'externalId', 1000),
      externalUrl: externalUrl === undefined ? null : httpUrl(externalUrl, 'externalUrl').href,
    })
    return Object.keys(extra).length ? store.updateDagTask(created.id, extra) : created
  }

  async function createLine(task, { role = 'implement', options = {}, prompt, externalId, upstreamReferences = [], resumeWorkspace } = {}) {
    let dir = workspaceDirectory(task.project_dir, workspaceRoots)
    if (resumeWorkspace) {
      const previous = store.getRunByLineId(resumeWorkspace.lineId)
      const conversation = await core.request('conversations.get', { id: resumeWorkspace.lineId })
      if (previous?.task_id !== task.id || !isAbsolute(resumeWorkspace.path) || conversation.workspacePath !== resumeWorkspace.path) {
        throw new HttpError(409, 'Source checkout is unavailable')
      }
      dir = resumeWorkspace.path
    }
    const origin = taskOrigin(task, externalId)
    const model = options.model ?? task.model
    const effort = options.effort ?? task.effort
    const worktree = resumeWorkspace ? false : options.useWorktree ?? task.use_worktree ?? (task.project_id ? true : undefined)
    const branch = resumeWorkspace ? null : options.branch ?? task.branch
    const peerCliEnabled = options.peerCliEnabled ?? task.peer_cli_enabled
    const requestedPaths = options.referencePaths ?? JSON.parse(task.reference_paths_json || '[]')
    const referencePaths = [...new Set([...requestedPaths.map((path) => workspaceReference(path, workspaceRoots)), ...upstreamReferences])]
    const vault = await knowledge?.reference(task)
    if (vault && !referencePaths.includes(vault)) referencePaths.push(vault)
    const nodeId = options.nodeId ?? task.node_id
    const agent = options.agent ?? task.agent
    // An inbox file in the primary checkout is absent in a new worktree or on another node.
    const direct = prompt || worktree || nodeId !== 'local' || role !== 'implement'
    const body = direct
      ? { prompt: prompt ?? [task.title, task.description, task.external_url].filter(Boolean).join('\n\n') }
      : { entryFile: await writeEntry(dir, task, origin) }
    const { url, token } = await resolveCoreConnection({ conclaveHome, conclaveUrl, conclaveToken, explicitConclaveUrl })
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/lines`
    url.search = url.hash = ''
    const response = await postJson(url, {
      dir, ...body, title: role === 'review' ? `Review · ${task.title}` : task.title, nodeId,
      ...(agent && { agent }), permissionMode: options.permissionMode ?? task.permission_mode, origin, autoStart: true,
      ...(model && { model }), ...(effort && { effort }), ...(branch && { branch }),
      ...(worktree != null && { worktree: Boolean(worktree) }),
      ...(referencePaths.length && { referencePaths }), ...(peerCliEnabled != null && { peerCliEnabled: Boolean(peerCliEnabled) }),
    }, { token })
    const line = await readJson(response.body ?? [], 502).catch(() => null)
    if (!response.ok) {
      const detail = line?.message ?? line?.error
      throw new Error(`Conclave Entry returned HTTP ${response.status}${typeof detail === 'string' ? `: ${detail.slice(0, 500)}` : ''}`)
    }
    const lineId = line?.lineId ?? line?.id ?? line?.line?.id ?? line?.conversation?.id
    if (!isLineId(lineId)) throw new Error('Conclave Entry did not return a Line ID')
    const conversation = line.conversation
    if (line.deduplicated && conversation?.draftText !== undefined && !conversation.initialMessage && !conversation.sessionId) {
      throw new Error(`Conclave imported Line ${lineId} as an unsent draft. Check its routing and permissions in Conclave, send its first message, then retry dispatch.`)
    }
    const run = store.createRun({
      taskId: task.id, lineId, role, nodeId, agent: conversation?.agent ?? agent, model: conversation?.chatOptions?.model ?? model,
      workspacePath: conversation?.workspacePath ?? dir,
    })
    void core?.refresh(lineId).catch(() => {})
    return { task: store.getTask(task.id), run, lineId, duplicate: Boolean(line.deduplicated) }
  }

  async function dispatchTask(task, override = {}) {
    const current = currentTask(task)
    if ((current.parent_id || current.council_config_json) && !override.newRun) throw new HttpError(409, 'Release the task through its DAG gate')
    const previous = current.line_id && store.getRunByLineId(current.line_id)
    if (current.line_id && previous?.status !== 'failed' && !override.newRun) {
      return { task: current, lineId: current.line_id, run: previous, duplicate: true }
    }
    const pending = dispatches.get(current.id)
    if (pending) return { ...await pending, duplicate: true }
    if (!['backlog', 'todo', 'in_progress', 'blocked'].includes(current.status) && !override.newRun) {
      throw new HttpError(409, 'Move this task to Backlog or Todo before dispatching it')
    }
    const externalId = current.line_id ? `bridge:task:${current.id}:implement:${store.listRuns(current.id).length + 1}` : undefined
    const operation = createLine(current, { externalId, ...override })
    dispatches.set(current.id, operation)
    try {
      return await operation
    } catch (failure) {
      const message = `Could not dispatch task: ${failure.message}`
      store.failTaskDispatch(task.id, message)
      throw new HttpError(failure.status ?? 502, message)
    } finally {
      dispatches.delete(current.id)
    }
  }

  async function reviewTask(task, input) {
    const current = currentTask(task)
    if (current.status !== 'in_review') throw new HttpError(409, 'Task must be in review')
    const implement = store.getRunByLineId(current.line_id)
    if (!implement) throw new HttpError(409, 'Implementation Run is missing')
    const options = routingOptions(input)
    if (!(options.agent || options.nodeId || options.model)) throw new HttpError(400, 'Select a reviewer node, agent or model')
    const key = `${current.id}:review`
    if (dispatches.has(key)) return { ...await dispatches.get(key), duplicate: true }
    const runs = store.listRuns(current.id)
    const existing = runs.find((run) => run.role === 'review' && ['queued', 'running', 'awaiting'].includes(run.status))
    if (existing) return { task: current, run: existing, lineId: existing.line_id, duplicate: true }
    const operation = (async () => {
      const index = await core.request('lines.index', { id: implement.line_id })
      if (!index?.content || !index.indexPath) throw new HttpError(502, 'Implementation Line index is unavailable')
      const range = [implement.commit_from, implement.commit_to].every(Boolean)
        ? `${implement.commit_from}..${implement.commit_to}` : 'unavailable'
      const prompt = [`Review: ${current.title}`, `Commit range: ${range}`, `Implementation index: ${index.indexPath}`, index.content].join('\n\n')
      // Include the thin index inline for reviewers on another node where the path may not exist.
      return createLine(current, { role: 'review', options, prompt, externalId: `bridge:task:${current.id}:review:${runs.length + 1}` })
    })()
    dispatches.set(key, operation)
    try { return await operation } finally { dispatches.delete(key) }
  }

  async function patchTask(task, patch, persist = store.updateTask) {
    const current = currentTask(task)
    if (!isObject(patch)) throw new HttpError(400, 'Task patch must be an object')
    const fields = {}
    const values = { ...patch }
    for (const key of ['model', 'effort', 'branch', 'agent']) {
      if (values[key] === null) { fields[key] = null; delete values[key] }
    }
    if (Object.hasOwn(patch, 'projectDir')) {
      fields.project_dir = workspaceDirectory(patch.projectDir, workspaceRoots)
    }
    if ((fields.project_dir && fields.project_dir !== current.project_dir) || (!current.project_id && patch.nodeId && patch.nodeId !== current.node_id)) {
      const path = fields.project_dir ?? current.project_dir
      const node = patch.nodeId ?? current.node_id
      fields.project_id = store.listProjects().find(project => project.project_dir === path && project.node_id === node)?.id ?? null
    }
    const options = routingOptions(values)
    const column = { nodeId: 'node_id', useWorktree: 'use_worktree', peerCliEnabled: 'peer_cli_enabled', referencePaths: 'reference_paths_json', permissionMode: 'permission_mode' }
    for (const [key, value] of Object.entries(options)) {
      fields[column[key] ?? key] = Array.isArray(value) ? JSON.stringify(value) : typeof value === 'boolean' ? Number(value) : value
    }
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
    const result = persist(current.id, fields)
    if (fields.status === 'done') await knowledge?.accepted(result)
    if (fields.status === 'archived') await knowledge?.archived(result)
    return result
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
    // An external Line can deliver its Exit before Bridge receives the dispatch response.
    if (!store.getRunByLineId(lineId)) {
      store.createRun({ taskId: task.id, lineId })
      void core?.refresh(lineId).catch(() => {})
    }
    return store.recordTaskExit({
      id: task.id, lineId, lastCommit, summaryPath, occurredAt,
      key: JSON.stringify([lineId, timestamp ?? lastCommit]),
    })
  }

  async function requestChanges(task, note, boundary = 'feedback') {
    const current = currentTask(task)
    const message = text(note, 'note', 16_000)
    if (!isLineId(current.line_id) || current.status !== 'in_review') {
      throw new HttpError(409, 'A dispatched task in review is required for feedback')
    }
    if (feedback.has(current.id)) throw new HttpError(409, 'Feedback is already being sent')
    const cwd = workspaceDirectory(current.project_dir, workspaceRoots)
    const marker = store.taskExitMarker(current.id)
    const completedTurn = store.getRunByLineId(current.line_id)?.turn_key
    const env = { ...process.env, CONCLAVE_HOME: conclaveHome }
    for (const key of ['CONCLAVE_CONVERSATION_ID', 'CONCLAVE_PEER_TARGETS', 'CONCLAVE_BIN']) delete env[key]
    feedback.add(current.id)
    try {
      const fresh = await knowledge?.fresh.open(current, boundary, message)
      if (fresh) {
        knowledge.changes(current)
        return store.updateTask(current.id, { feedback: message })
      }
      const sendCli = () => runConclave(['conclave', 'send', current.line_id, '--', message], { cwd, env })
      if (core) {
        try {
          await core.request('conversations.send', { id: current.line_id, text: message, ref: randomUUID() })
        } catch (failure) {
          if (failure.code !== 'CORE_OFFLINE' && failure.code !== -32601) throw failure
          await sendCli()
        }
      } else {
        await sendCli()
      }
      knowledge?.changes(current)
      const run = store.getRunByLineId(current.line_id)
      if (run?.turn_key !== completedTurn) return store.updateTask(current.id, { feedback: message })
      if (store.taskExitMarker(current.id) === marker && run?.status === 'completed') store.resumeRun(current.line_id)
      const updated = store.saveTaskFeedback(current.id, message, marker)
      void core?.refresh(current.line_id).catch(() => {})
      return updated
    } catch (failure) {
      throw new HttpError(502, `conclave send failed: ${failure.message}`)
    } finally {
      feedback.delete(current.id)
    }
  }

  return {
    createTask, patchTask, dispatchTask, createLine, reviewTask, onExit, requestChanges,
    setKnowledge(value) { knowledge = value },
    approveTask: task => patchTask(task, { status: 'done' }),
    archiveTask: task => patchTask(task, { status: 'archived' }),
  }
}
