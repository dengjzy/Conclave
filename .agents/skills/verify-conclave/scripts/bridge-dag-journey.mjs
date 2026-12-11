import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function verifyDag({ api, until, box, out, start, stop, rpc }) {
  const setup = await rpc.call('projects.config', { path: box.sampleRepo })
  if (setup && !setup.trusted) await rpc.call('projects.trustConfig', { path: setup.path, hash: setup.hash })
  // This isolated Core keeps completed speakers' idle processes for interactive follow-up.
  await rpc.call('system.setChatSettings', { maxConcurrentAgents: 40, agentConcurrency: { claude: 30, pi: 10 } })
  const create = async (title, options = {}) => (await api('tasks', {
    title, projectDir: box.sampleRepo, agent: 'claude', ...options,
  })).task
  const parent = await create('Parallel delivery')
  const route = id => 'tasks/' + id
  const graph = async () => (await api(route(parent.id) + '/dag')).tasks
  const runs = async task => (await api(route(task.id) + '/runs')).runs
  const waitReview = async task => until(task.title + ' review', async () => (await graph()).find(row => row.id === task.id && row.status === 'in_review'), 30000)
  const { tasks } = await api(route(parent.id) + '/apply-template', { templateId: 'parallel-development' })
  const [plan,a,b,merge] = tasks
  await api(route(plan.id) + '/release', {})
  await waitReview(plan)
  const replies = join(box.scratchDir, 'claude-config', 'reply.json')
  const requestId = 'verify-parallel-worktrees'
  await writeFile(replies, JSON.stringify({ text: 'Finished parallel work.', waitForRequest: requestId,
    frames: [{ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool',
      tool_name: 'Write', input: { file_path: 'parallel.md', content: 'done' }, tool_use_id: 'parallel-write' } }] }))
  await api(route(plan.id) + '/approve', {})
  const parallel = await until('both independent worktrees awaiting approval', async () => {
    const { events } = await api('inbox')
    const approvals = [a,b].map(task => events.find(event => event.kind === 'needs_approval' && event.task_id === task.id))
    if (!approvals.every(Boolean)) return false
    const records = await Promise.all([runs(a),runs(b)])
    return records.every(([run]) => run?.status === 'awaiting') && { approvals, records, at: Date.now() }
  })
  await writeFile(replies, JSON.stringify({ text: 'Verified this DAG node.' }))
  await Promise.all(parallel.approvals.map(event => api('inbox/' + event.id + '/respond', { decision: 'allow' })))
  await Promise.all([waitReview(a),waitReview(b)])
  const [[runA], [runB]] = await Promise.all([runs(a), runs(b)])
  const overlapMs = Math.min(Date.parse(runA.completed_at), Date.parse(runB.completed_at)) -
    Math.max(Date.parse(runA.started_at), Date.parse(runB.started_at))
  assert.ok(overlapMs > 0, 'Sibling run intervals must overlap')
  assert.notEqual(runA.workspace_path, runB.workspace_path)
  assert.notEqual(runA.workspace_path, box.sampleRepo)
  assert.notEqual(runB.workspace_path, box.sampleRepo)
  const index = await rpc.call('lines.index', { id: runB.line_id })
  assert.ok(index.content.includes('Upstream: Plan'))
  assert.ok(index.content.includes('Outputs:'))
  for (const task of [a,b]) await api(route(task.id) + '/approve', {})
  assert.equal((await runs(merge)).length, 0)
  await until('Manual gate', () => api('inbox').then(result => result.events.some(event => event.task_id === merge.id && event.kind === 'unblocked')))
  await api(route(merge.id) + '/release', {})
  await waitReview(merge)
  const before = (await runs(b)).length
  const { affected } = await api(route(merge.id) + '/rework', { targetId: a.id, note: 'Recheck implementation A' })
  assert.deepEqual(new Set(affected), new Set([a.id, merge.id]))
  await waitReview(a)
  await api(route(a.id) + '/approve', {})
  await api(route(merge.id) + '/release', {})
  await waitReview(merge)
  const after = (await runs(b)).length
  assert.equal(after - before, 0)
  assert.deepEqual(await Promise.all(tasks.map(async task => (await runs(task)).length)), [1,2,1,2])
  const councilParent = await create('Council checkpoint recovery')
  const config = { mode: 'relay', members: [{ agent: 'claude' }, { agent: 'pi', nodeId: 'sandbox-offline-node' }] }
  const council = await create('Council with offline speaker', { parentId: councilParent.id, status: 'todo', councilConfig: config })
  const councilState = async () => (await api(route(councilParent.id) + '/dag')).tasks[0]
  await api(route(council.id) + '/release', {})
  const blocked = await until('Council stopped at the offline speaker', async () => {
    const task = await councilState()
    return task.status === 'blocked' && task
  }, 30000)
  const checkpoint = JSON.parse(blocked.checkpoint_json)
  assert.equal(checkpoint.completed.length, 1)
  await stop()
  await start()
  assert.deepEqual(JSON.parse((await councilState()).checkpoint_json), checkpoint)
  await api(route(council.id), { councilConfig: { mode: 'relay', members: [{ agent: 'claude' }, { agent: 'pi' }] } }, 'PATCH')
  const failure = (await api('inbox')).events.find(event => event.kind === 'run_failed' && event.task_id === council.id)
  assert.ok(failure, 'The failed Council speaker must be actionable in Inbox')
  const retry = await api('inbox/' + failure.id + '/retry', {})
  assert.equal(retry.event.state, 'archived')
  assert.equal((await api('inbox?view=archived')).events.filter(event => event.id === failure.id).length, 1)
  const final = await until('Council resumed', async () => {
    const task = await councilState()
    return task.status === 'in_review' && task
  }, 30000)
  const completed = JSON.parse(final.checkpoint_json).completed
  assert.deepEqual(completed.map(member => member.member), ['claude','pi'])
  assert.equal(completed[0].lineId, checkpoint.completed[0].lineId)
  assert.equal((await runs(council)).filter(run => run.agent === 'claude').length, 1)
  await writeFile(join(out,'dag-result.json'), JSON.stringify({ parentId: parent.id, runA, runB, overlapMs, bothAwaitingAt: parallel.at, siblingRuns: { before, after },
    retriedAlert: failure.id, finalGraph: await graph(), councilBefore: checkpoint, councilAfter: completed }, null, 2))
}
