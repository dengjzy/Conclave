import { automationChannels, automationWorkspace, verifyAutomation, verifyChannels } from './bridge-automation.mjs'
import { verifyKnowledge } from './bridge-knowledge.mjs'
import { verifyDag } from './bridge-dag-journey.mjs'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'

const exec = promisify(execFile)
const sandbox = fileURLToPath(new URL('./sandbox.mjs', import.meta.url))
const bridge = fileURLToPath(new URL('../../../../conclave-bridge/bin/conclave-bridge.mjs', import.meta.url))
const out = resolve(process.argv[2])
const descriptor = join(out, 'sandbox.json')
await mkdir(out, { recursive: true })
await exec(process.execPath, [sandbox, 'start', '--out', out, '--fake-agents', '--fake-pi'])
const box = JSON.parse(await readFile(descriptor, 'utf8'))
const env = { ...process.env, HOME: box.scratchDir, CONCLAVE_HOME: box.home, CONCLAVE_BRIDGE_TOKEN: randomBytes(32).toString('hex') }
const config = join(box.scratchDir, 'bridge.json')
const state = join(box.scratchDir, 'state.sqlite')
const fixture = join(box.scratchDir, 'claude-config', 'reply.json')
let external
let url, processHandle, closed, rpc
async function start() {
  processHandle = spawn(process.execPath, [bridge, 'start', '--config', config, '--state', state, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  closed = new Promise(resolve => processHandle.once('close', resolve))
  const reader = createInterface({ input: processHandle.stdout })
  try {
    for await (const line of reader) {
      const match = /listening at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) { url = match[1]; return }
    }
    throw new Error('Bridge closed during startup')
  } finally { reader.close() }
}
async function stop() {
  if (!processHandle) return
  processHandle.kill('SIGTERM')
  const timer = setTimeout(() => processHandle.kill('SIGKILL'), 5000)
  try { await closed } finally { clearTimeout(timer); processHandle = null }
}
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(url + '/api/' + path, { method,
    headers: { Authorization: 'Bearer ' + env.CONCLAVE_BRIDGE_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
  const data = await response.json()
  assert.ok(response.ok, method + ' ' + path + ' ' + response.status + ' ' + JSON.stringify(data))
  return data
}
async function until(label, read, timeout = 15000) {
  const end = Date.now() + timeout
  do {
    const result = await read()
    if (result) return result
    await delay(60)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + label)
}
try {
  const doctor = await exec(process.execPath, [sandbox, 'doctor', '--sandbox', descriptor])
  await writeFile(join(out, 'doctor.json'), doctor.stdout)
  external = await automationWorkspace()
  await writeFile(config, JSON.stringify({ ...automationChannels(box.sampleRepo, env.CONCLAVE_BRIDGE_TOKEN), tokenEnv: 'CONCLAVE_BRIDGE_TOKEN', conclaveHome: box.home,
    conclaveUrl: new URL(box.url).origin, conclaveToken: new URL(box.wsUrl).searchParams.get('token'), workspaceRoots: [box.sampleRepo, external.project],
    vaultDir: join(box.scratchDir, 'vaults') }), { mode: 0o600 })
  await start()
  rpc = await connectRpc(box.wsUrl)
  const projectConfig = await rpc.call('projects.config', { path: box.sampleRepo })
  if (projectConfig) await rpc.call('projects.trustConfig', { path: box.sampleRepo, hash: projectConfig.hash })
  const req = 'verify-bridge-approval'
  await writeFile(fixture, JSON.stringify({ text: 'Verified the approval round trip.', waitForRequest: req,
    assistantUsage: { input_tokens: 10, cache_read_input_tokens: 7, cache_creation_input_tokens: 3 },
    frames: [{ type: 'control_request', request_id: req, request: { subtype: 'can_use_tool',
      tool_name: 'Write', input: { file_path: 'fixture.md', content: 'sandbox' }, tool_use_id: 'test-write' } }] }))
  const { task } = await api('tasks', { title: 'Worktree approval journey', description: 'Inspect the sample repository.',
    agent: 'claude', projectDir: box.sampleRepo, permissionMode: 'ask', useWorktree: true })
  const route = 'tasks/' + task.id
  const { lineId } = await api(route + '/dispatch', {})
  const line = await rpc.call('conversations.get', { id: lineId })
  assert.notEqual(line.workspacePath, box.sampleRepo)
  const worktrees = await exec('git', ['-C', box.sampleRepo, 'worktree', 'list', '--porcelain'])
  assert.ok(worktrees.stdout.includes('worktree ' + line.workspacePath))
  const approval = () => api('inbox').then(({ events }) => events.find(event => event.task_id === task.id && event.kind === 'needs_approval'))
  const event = await until('approval', approval)
  await stop()
  await start()
  assert.equal((await until('restored approval', approval)).id, event.id)
  const before = Date.now()
  await api('inbox/' + event.id + '/respond', { decision: 'allow' })
  const inReview = () => api('tasks').then(({ tasks }) => tasks.find(t => t.id === task.id && t.status === 'in_review'))
  const reviewed = await until('automatic review', inReview, 5000)
  const elapsed = Date.now() - before
  assert.ok(elapsed < 5000)
  const { runs: [impl] } = await api(route + '/runs')
  assert.ok(impl.commit_from && impl.commit_to && impl.summary_path)
  const index = await rpc.call('lines.index', { id: lineId })
  assert.equal(index.usage.contextUsedTokens, 20)
  assert.equal(index.usage.contextWindowTokens, null)
  const { lineId: reviewLine } = await api(route + '/review', { agent: 'pi', nodeId: 'local' })
  const review = await until('review run', async () => {
    const result = await rpc.call('lines.index', { id: reviewLine })
    return result.workCount && result
  })
  await writeFile(fixture, JSON.stringify({ text: 'Implemented the requested fixes.' }))
  const reviewer = await until('completed review run', async () =>
    (await api(route + '/runs')).runs.find(row => row.line_id === reviewLine && row.status === 'completed'))
  const { summary: feedback } = await api(route + '/runs/' + reviewer.id + '/review-summary')
  assert.match(feedback, /Commit range:/)
  await api(route + '/send-fixes', { note: feedback })
  await until('implementation fixes', async () => (await rpc.call('lines.index', { id: lineId })).workCount >= 2)
  await until('second automatic review', inReview)
  await stop()
  await start()
  const { runs } = await api(route + '/runs')
  const { events } = await api('inbox')
  assert.equal(runs.filter(r => r.line_id === lineId).length, 1)
  assert.equal(runs.filter(r => r.line_id === reviewLine).length, 1)
  assert.equal(events.filter(e => e.kind === 'needs_approval' && e.task_id === task.id).length, 0)
  const archived = await api('inbox?view=archived')
  assert.deepEqual(archived.events.filter(e => e.kind === 'needs_approval' && e.task_id === task.id).map(e => e.id), [event.id])
  await writeFile(join(out, 'workbench-result.json'), JSON.stringify({ elapsedMs: elapsed, lineId, reviewLine, task: reviewed,
    runs, usage: index.usage, reviewWorkCount: review.workCount, worktrees: worktrees.stdout, approvalId: event.id }, null, 2))
  if (process.argv[3]) {
    const driver = fileURLToPath(new URL('../../../../conclave-bridge/test/board-web.py', import.meta.url))
    const result = await exec(process.argv[3], [driver, '--sandbox', descriptor, '--bridge-url', url, '--out', out], { env: { ...env, HOME: process.env.HOME }, timeout: 180000 })
    process.stdout.write(result.stdout)
  }
  await verifyDag({ api, until, box, out, start, stop, rpc })
  if (process.argv[3]) {
    const driver = fileURLToPath(new URL('../../../../conclave-bridge/test/dag_browser.py', import.meta.url))
    const result = await exec(process.argv[3], [driver, '--sandbox', descriptor, '--bridge-url', url, '--out', out],
      { env: { ...env, HOME: process.env.HOME }, timeout: 180000 })
    process.stdout.write(result.stdout)
  }
  await verifyKnowledge({ api, until, box, out, fixture, rpc, restart: async () => { await stop(); await start() } })
  if (process.argv[3]) {
    const driver = fileURLToPath(new URL('../../../../conclave-bridge/test/knowledge_web.py', import.meta.url))
    const result = await exec(process.argv[3], [driver, '--bridge-url', url, '--out', out],
      { env: { ...env, HOME: process.env.HOME, PYTHONDONTWRITEBYTECODE: '1' }, timeout: 90000 })
    process.stdout.write(result.stdout)
  }
  await verifyAutomation({api, box, fixture, out, rpc, until, externalProject: external.project, restart: async () => { await stop(); await start() }})
  await verifyChannels({api, url, secret:env.CONCLAVE_BRIDGE_TOKEN, out})
  if (process.argv[3]) {
    const driver = fileURLToPath(new URL('../../../../conclave-bridge/test/automation-web.py', import.meta.url))
    const result = await exec(process.argv[3], [driver, '--sandbox', descriptor, '--bridge-url', url, '--out', out],
      { env: { ...env, HOME: process.env.HOME }, timeout: 180000 })
    process.stdout.write(result.stdout)
  }
  console.log('Bridge workbench journey passed · ' + out)
} catch (error) {
  console.error(error)
  throw error
} finally {
  rpc?.close()
  await stop()
  try { await exec(process.execPath, [sandbox, 'stop', '--sandbox', descriptor]) } finally { await external?.close() }
}
