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

export function startAutopilot({ autopilots, board, store, now = () => new Date(),
  onError = (error, job) => console.error(`Autopilot ${job.id}: ${error.message}`) }) {
  const jobs = autopilots.filter(({ enabled }) => enabled !== false)
    .map((job) => ({ ...job, matches: parseCron(job.cron) }))
  const pending = new Map()
  let closed = false

  function run(job, externalId) {
    let work = pending.get(externalId)
    if (work) return work
    if (store.getTaskByExternalId(externalId)) return
    work = Promise.resolve().then(async () => {
      const task = await board.createTask({
        title: job.title,
        description: job.prompt,
        projectDir: job.projectDir,
        nodeId: job.nodeId,
        agent: job.agent,
        permissionMode: job.permissionMode,
        source: 'autopilot',
        externalId,
      })
      await board.dispatchTask(task)
    }).catch((error) => onError(error, job)).finally(() => pending.delete(externalId))
    pending.set(externalId, work)
    return work
  }

  async function tick() {
    if (closed || !jobs.length) return
    const date = new Date(now())
    const minute = localMinute(date)
    await Promise.all(jobs.filter((job) => job.matches(date)).map((job) => run(job, `autopilot:${job.id}:${minute}`)))
  }

  const tryTick = () => void tick().catch((error) => console.error(`Autopilot tick: ${error.message}`))
  const timer = jobs.length ? setInterval(tryTick, 60_000).unref() : undefined
  if (timer) tryTick()
  return {
    tick,
    async close() {
      closed = true
      clearInterval(timer)
      await Promise.allSettled(pending.values())
    },
  }
}
