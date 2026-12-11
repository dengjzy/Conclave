import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

// Core excludes scratch directories when it scans external CLI transcripts.
export async function automationWorkspace() {
  const inTemporaryDirectory = (root, dir) => {
    const rel = relative(root, dir)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
  }
  const cwd = process.cwd()
  const scratch = [tmpdir(), '/tmp', '/private/tmp']
  const parent =
    process.env.CCB_EXTERNAL_TEST_ROOT ?? (scratch.some((root) => inTemporaryDirectory(root, cwd)) ? '/dev/shm' : cwd)
  if (scratch.some((root) => inTemporaryDirectory(root, parent)))
    throw new Error('CCB_EXTERNAL_TEST_ROOT must be outside temporary directories')
  const project = await mkdtemp(join(parent, '.conclave-external-session-'))
  return { project, close: () => rm(project, { recursive: true, force: true }) }
}

export async function verifyAutomation({ api, box, fixture, out, rpc, until, restart, externalProject }) {
  const suffix = randomUUID().slice(0, 8)
  const cwd = join(box.sampleRepo, 'automation-' + suffix)
  await mkdir(cwd)
  const project = (await api('projects', { name: 'Automation ' + suffix, projectDir: externalProject })).project
  const poll = 'projects/' + project.id + '/external-sync'
  await api(poll, { enabled: true })
  await until('Bridge to Core connection', async () => {
    try {
      await api(poll + '/poll', {})
      return true
    } catch {
      return false
    }
  })
  await writeFile(fixture, JSON.stringify({ text: 'Completed automation verification.' }))
  await writeFile(join(cwd, 'runbook.md'), 'Record this sandbox automation.')
  const { autopilot } = await api('autopilots', {
    title: 'Runbook ' + suffix,
    cron: '0 0 31 2 *',
    projectDir: cwd,
    agent: 'claude',
    runbook_path: 'runbook.md',
    mode: 'run_only',
  })
  const job = 'autopilots/' + autopilot.id
  const readOccurrence = (sql, ...args) => {
    const db = new DatabaseSync(join(box.scratchDir, 'state.sqlite'), { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout=3000')
      return db.prepare(sql).get(...args)
    } finally { db.close() }
  }
  await api(job, { cron: '* * * * *' }, 'PATCH')
  await restart()
  const run = await until('scheduled run_only occurrence', () => readOccurrence(
    'SELECT occurrence,status,line_id AS lineId,task_id AS taskId FROM autopilot_runs WHERE autopilot_id = ? AND line_id IS NOT NULL',
    autopilot.id,
  ))
  assert.match(run.occurrence, /:\d{4}-\d\d-\d\dT\d\d:\d\d$/)
  assert.equal(run.taskId, null)
  await api(job, { mode: 'create_task', cron: '0 0 31 2 *' }, 'PATCH')
  const index = await until('runbook completed', async () => {
    const index = await rpc.call('lines.index', { id: run.lineId })
    return index.workCount > 0 && index
  })
  assert.match(index.content, /Record this sandbox automation/)
  assert.ok(!(await api('tasks')).tasks.some((task) => task.line_id === run.lineId))
  const cardRun = (await api(job + '/run', {})).result
  assert.ok(cardRun.taskId && cardRun.lineId)
  await until('Autopilot card ready for review', async () =>
    (await api('tasks')).tasks.find((t) => t.id === cardRun.taskId && t.status === 'in_review'),
  )
  await restart()
  await until('both successful occurrences settled after restart', () => readOccurrence(
    "SELECT count(*) AS settled FROM autopilot_runs WHERE autopilot_id = ? AND status = 'completed'",
    autopilot.id,
  ).settled === 2)
  const beforeFailures = (await api('autopilots')).autopilots.find((entry) => entry.id === autopilot.id)
  assert.deepEqual([beforeFailures.enabled, beforeFailures.consecutiveFailures], [true, 0])
  assert.ok(!(await api('inbox')).events.some((event) => event.kind === 'autopilot_disabled' &&
    JSON.parse(event.payload_json).jobId === autopilot.id))
  await api(job, { runbook_path: 'missing.md' }, 'PATCH')
  for (let i = 0; i < 3; i++) assert.equal((await api(job + '/run', {})).result.status, 'failed')
  const alarm = (await api('inbox')).events.filter(
    (event) => event.kind === 'autopilot_disabled' && JSON.parse(event.payload_json).jobId === autopilot.id,
  )
  assert.equal(alarm.length, 1)
  const sessionId = randomUUID()
  const transcript = join(box.scratchDir, 'claude-config', 'projects', 'automation-fixture')
  await mkdir(transcript, { recursive: true })
  const shared = { cwd: externalProject, sessionId, timestamp: new Date().toISOString(), isSidechain: false }
  await writeFile(
    join(transcript, sessionId + '.jsonl'),
    [
      {
        ...shared,
        type: 'user',
        uuid: 'u1',
        parentUuid: null,
        message: { role: 'user', content: 'Imported external CLI work' },
      },
      {
        ...shared,
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'u1',
        message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n') + '\n',
  )
  const key = 'external:local:claude:' + sessionId
  async function imported() {
    await api(poll + '/poll', {})
    return (await api('tasks')).tasks.find((task) => task.external_id === key)
  }
  const importedTask = await until('external session import', imported)
  assert.equal(importedTask.project_id, project.id)
  assert.ok(importedTask.line_id)
  await until('imported terminal turn indexed', async () =>
    (await api('tasks/' + importedTask.id + '/runs')).runs.find(
      (run) => run.status === 'completed' && run.summary_path,
    ),
  )
  if (restart) await restart()
  assert.equal((await api('autopilots')).autopilots.find((entry) => entry.id === autopilot.id).enabled, false)
  await until('Core reconnected after restart', async () => {
    try {
      return await imported()
    } catch {
      return false
    }
  })
  assert.equal((await api('tasks')).tasks.filter((task) => task.external_id === key).length, 1)
  assert.equal((await api('tasks/' + importedTask.id + '/runs')).runs.length, 1)
  const state = new DatabaseSync(join(box.scratchDir, 'state.sqlite'), { readOnly: true })
  let stored
  try {
    stored = {
      job: state.prepare('SELECT id,enabled,consecutive_failures FROM autopilots WHERE id = ?').get(autopilot.id),
      outcomes: state
        .prepare('SELECT status,line_id,task_id FROM autopilot_runs WHERE autopilot_id = ? ORDER BY rowid')
        .all(autopilot.id),
      external: state
        .prepare('SELECT task_id,line_id,status FROM task_runs WHERE line_id = ?')
        .get(importedTask.line_id),
    }
    assert.deepEqual([stored.job.enabled, stored.job.consecutive_failures], [0, 3])
    assert.deepEqual(stored.outcomes.map((row) => row.status), ['completed', 'completed', 'failed', 'failed', 'failed'])
    assert.equal(stored.external.status, 'completed')
  } finally {
    state.close()
  }
  await writeFile(
    join(out, 'automation-result.json'),
    JSON.stringify(
      {
        jobId: autopilot.id,
        run: { ...run, status: stored.outcomes[0].status },
        cardRun: { ...cardRun, status: stored.outcomes[1].status },
        failuresAfterSuccessfulRuns: beforeFailures.consecutiveFailures,
        projectTitle: project.name,
        projectId: project.id,
        trippedAfter: 3,
        stored,
        inboxAlarm: alarm[0].id,
        externalLine: importedTask.line_id,
      },
      null,
      2,
    ),
  )
}

export function automationChannels(dir, secret) {
  return {
    connectors: { signed: { kind: 'github', dir, taskStatus: 'backlog', webhookSecret: secret } },
    channels: {
      telegram: { kind: 'telegram', projectDir: dir, chatId: '42', secret, botToken: 'fixture-only' },
      feishu: {
        kind: 'feishu',
        projectDir: dir,
        chatId: 'sandbox',
        secret,
        appId: 'fixture-only',
        appSecret: 'fixture-only',
      },
    },
  }
}

export async function verifyChannels({ api, url, secret, out }) {
  async function post(path, body, headers = {}) {
    const res = await fetch(url + path, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', ...headers },
    })
    return { status: res.status, body: await res.json() }
  }
  const issue = JSON.stringify({
    repository: { full_name: 'sandbox/issues' },
    issue: { number: 2, title: 'Signed delivery', id: 2 },
  })
  const signature = 'sha256=' + createHmac('sha256', secret).update(issue).digest('hex')
  assert.equal((await post('/hooks/intake/signed', issue + ' ', { 'x-hub-signature-256': signature })).status, 401)
  const signed = await post('/hooks/intake/signed', issue, { 'x-hub-signature-256': signature })
  assert.equal(signed.status, 201)
  const update = JSON.stringify({ update_id: 1, message: { chat: { id: 42 }, text: 'Telegram delivery' } })
  const tg = () => post('/hooks/channels/telegram', update, { 'x-telegram-bot-api-secret-token': secret })
  const first = await tg()
  assert.ok(first.body.taskId)
  assert.equal((await tg()).body.taskId, first.body.taskId)
  const challenge = await post(
    '/hooks/channels/feishu',
    JSON.stringify({ type: 'url_verification', token: secret, challenge: 'sandbox' }),
  )
  assert.deepEqual(challenge.body, { challenge: 'sandbox' })
  const feishu = await post(
    '/hooks/channels/feishu',
    JSON.stringify({
      header: { token: secret, event_id: 'abc', event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_type: 'user' },
        message: { message_type: 'text', chat_id: 'sandbox', content: '{"text":"Feishu delivery"}' },
      },
    }),
  )
  assert.ok(feishu.body.taskId)
  const cards = (await api('tasks')).tasks.map((task) => task.id)
  assert.ok([signed.body.task.id, first.body.taskId, feishu.body.taskId].every((id) => cards.includes(id)))
  await writeFile(
    join(out, 'channel-result.json'),
    JSON.stringify(
      { signatureReject: 401, github: signed.body.task.id, telegram: first.body.taskId, feishu: feishu.body.taskId },
      null,
      2,
    ),
  )
}
