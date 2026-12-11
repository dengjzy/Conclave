import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { HttpError, MAX_JSON_BYTES } from './http.mjs'
import { localArtifact, workspaceDirectory } from './paths.mjs'
import { latestChatItem } from './core-sync.mjs'

const fields = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },
]

function cronField(expression, { name, min, max }) {
  const values = new Set()
  for (const item of expression.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item)
    if (!match) throw new Error(`Invalid cron ${name}: ${item}`)
    const [, range, stepText] = match
    const [start, end = start] = range === '*' ? [min, max] : range.split('-').map(Number)
    const step = Number(stepText ?? '1')
    if (start < min || end > max || start > end || !Number.isSafeInteger(step) || step < 1 ||
        (stepText !== undefined && range !== '*' && start === end)) {
      throw new Error(`Invalid cron ${name}: ${item}`)
    }
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return values
}

export function parseCron(expression) {
  const parts = typeof expression === 'string' ? expression.trim().split(/\s+/) : []
  if (parts.length !== fields.length) throw new Error('Cron requires five fields: minute hour day-of-month month day-of-week')
  const [minutes, hours, days, months, weekdays] = parts.map((part, index) => cronField(part, fields[index]))
  if (weekdays.has(7)) weekdays.add(0)
  const bothDaysRestricted = !parts[2].startsWith('*') && !parts[4].startsWith('*')
  return (date) => {
    const monthDay = days.has(date.getDate())
    const weekDay = weekdays.has(date.getDay())
    return minutes.has(date.getMinutes()) && hours.has(date.getHours()) && months.has(date.getMonth() + 1) &&
      (bothDaysRestricted ? monthDay || weekDay : monthDay && weekDay)
  }
}

function localMinute(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function validateJob(input, workspaceRoots) {
  if (!input || typeof input.id !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,79}$/.test(input.id ?? ''))
    throw new HttpError(400, 'Invalid Autopilot ID')
  try {
    parseCron(input.cron)
  } catch (error) {
    throw new HttpError(400, error.message)
  }
  const { id, cron, enabled = true, nodeId = 'local', mode = 'create_task', failureLimit = 3 } = input
  if (
    !['create_task', 'run_only'].includes(mode) ||
    typeof enabled !== 'boolean' ||
    !Number.isSafeInteger(failureLimit) ||
    failureLimit < 1 ||
    failureLimit > 100
  ) {
    throw new HttpError(400, 'Invalid Autopilot mode, enabled or failureLimit')
  }
  const job = {
    id,
    cron,
    enabled,
    mode,
    failureLimit,
    projectDir: workspaceDirectory(input.projectDir, workspaceRoots),
  }
  for (const [key, limit] of [
    ['title', 500],
    ['prompt', MAX_JSON_BYTES],
    ['nodeId', 200],
    ['agent', 200],
    ['model', 300],
    ['permissionMode', 200],
    ['runbook_path', 2000],
  ]) {
    const value = key === 'nodeId' ? nodeId : input[key]
    if (value == null) continue
    if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0'))
      throw new HttpError(400, `Invalid ${key}`)
    job[key] = value.trim()
  }
  if (!job.title || (!job.prompt && !job.runbook_path))
    throw new HttpError(400, 'A title and prompt or runbook_path are required')
  if (
    job.runbook_path &&
    (!job.runbook_path.endsWith('.md') ||
      /[\\:\x00]/.test(job.runbook_path) ||
      job.runbook_path.split('/').some((part) => part === '..' || part === '.' || !part))
  )
    throw new HttpError(400, 'Invalid Markdown runbook path')
  return job
}

async function renderJob(job, workspaceRoots) {
  if (!job.runbook_path) return job.prompt
  const root = workspaceDirectory(job.projectDir, workspaceRoots)
  const path = await localArtifact(root, job.runbook_path)
  const file = await open(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_JSON_BYTES) throw new Error('Invalid Markdown runbook')
    const buffer = Buffer.alloc(MAX_JSON_BYTES + 1)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead > MAX_JSON_BYTES) throw new Error('Runbook exceeds size limit')
    return [job.prompt, buffer.subarray(0, bytesRead).toString('utf8')].filter(Boolean).join('\n\n')
  } finally {
    await file.close()
  }
}

async function requestCore(core, method, params) {
  // The scheduler starts alongside the Core socket when the Bridge restarts.
  const deadline = Date.now() + 3000
  for (;;) {
    try {
      return await core.request(method, params)
    } catch (error) {
      if (error.code !== 'CORE_OFFLINE' || Date.now() >= deadline) throw error
      await delay(150)
    }
  }
}

export function startAutopilot({
  autopilots = [],
  board,
  store,
  core,
  workspaceRoots = [],
  now = () => new Date(),
  onChange = () => {},
  onError = (error, job) => console.error(`Autopilot ${job.id}: ${error.message}`),
}) {
  for (const job of autopilots) store.saveAutopilot({ mode: 'create_task', failureLimit: 3, ...job }, true)
  const pending = new Map()
  let closed = false

  function dispatch(job, key) {
    if (pending.has(key)) return pending.get(key)
    const lease = store.claimAutopilot(job.id, key, new Date(now()).getTime())
    if (!lease) return Promise.resolve(store.getOccurrence(key))
    const work = (async () => {
      try {
        const prompt = await renderJob(job, workspaceRoots)
        let lineId, taskId
        if (job.mode === 'run_only') {
          const result = await requestCore(core, 'lines.create', {
            dir: job.projectDir,
            nodeId: job.nodeId,
            agent: job.agent,
            model: job.model,
            permissionMode: job.permissionMode,
            title: job.title,
            prompt,
            autoStart: true,
            origin: { source: 'bridge://autopilot', externalId: key },
          })
          lineId = result.conversation.id
        } else {
          const card = await board.createTask({
            title: job.title,
            description: prompt,
            projectDir: job.projectDir,
            nodeId: job.nodeId,
            agent: job.agent,
            model: job.model,
            permissionMode: job.permissionMode,
            source: 'autopilot',
            externalId: key,
          })
          const result = await board.dispatchTask(card)
          lineId = result.lineId
          taskId = card.id
        }
        store.recordDispatched(key, lease, lineId, taskId)
      } catch (error) {
        store.settleAutopilot(key, error.message, lease)
        onError(error, job)
      }
      onChange()
      return store.getOccurrence(key)
    })().finally(() => pending.delete(key))
    pending.set(key, work)
    return work
  }

  async function reconcile(entry) {
    const job = store.getAutopilot(entry.autopilot_id)
    if (!job || closed) return
    if (entry.status === 'dispatching') {
      if (job.enabled && entry.lease_until <= new Date(now()).getTime()) await dispatch(job, entry.occurrence)
      return
    }
    const run = store.getRunByLineId(entry.line_id)
    if (run) {
      if (!['failed', 'completed'].includes(run.status)) return
      store.settleAutopilot(entry.occurrence, run.status === 'failed' ? run.error || 'Run failed' : null)
    } else if (core && !entry.task_id) {
      // The job's mode may have changed since this occurrence was dispatched.
      const line = await requestCore(core, 'conversations.get', { id: entry.line_id })
      if (line.nodeOffline) return
      const phase = line.initialMessage?.phase
      if (['failed', 'uncertain'].includes(phase) || (!line.sessionId && line.lastExit?.code)) {
        store.settleAutopilot(entry.occurrence, line.initialMessage?.error || 'Agent failed')
      } else if ((line.chat?.turn === 'idle' || (!line.chat && !line.sessionId && line.lastExit)) &&
          !line.starting && (!phase || phase === 'sent')) {
        const turn = await latestChatItem(core.request.bind(core), entry.line_id, (item) => item.kind === 'turn')
        if (!turn) return
        store.settleAutopilot(entry.occurrence, turn.state === 'completed' ? null : turn.error || `Turn ${turn.state}`)
      } else return
    } else return
    onChange()
  }

  let ticking
  function tick() {
    if (closed) return Promise.resolve()
    if (ticking) return ticking
    ticking = (async () => {
      for (const entry of store.pendingOccurrences()) {
        await reconcile(entry).catch((error) => onError(error, { id: entry.autopilot_id }))
      }
      const date = new Date(now())
      for (const job of store.listAutopilots()) {
        if (!closed && job.enabled && parseCron(job.cron)(date)) {
          await dispatch(job, `autopilot:${job.id}:${localMinute(date)}`)
        }
      }
    })().finally(() => {
      ticking = null
    })
    return ticking
  }
  const tryTick = () => void tick().catch((error) => onError(error, { id: 'scheduler' }))
  const timer = setInterval(tryTick, 60000).unref()
  tryTick()
  return {
    tick,
    runNow(id) {
      const job = store.getAutopilot(id)
      if (!job) throw new HttpError(404, 'Autopilot not found')
      if (closed) throw new HttpError(503, 'Autopilot stopped')
      return dispatch(job, `autopilot:${job.id}:manual:${randomUUID()}`)
    },
    async close() {
      closed = true
      clearInterval(timer)
      await ticking
      await Promise.allSettled(pending.values())
    },
  }
}
