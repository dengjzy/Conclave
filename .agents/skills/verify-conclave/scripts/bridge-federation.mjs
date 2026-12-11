import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'
import { createBridgeServer } from '../../../../conclave-bridge/src/server.mjs'
import { openStore } from '../../../../conclave-bridge/src/store.mjs'
import { nodeInput, remoteNode, runWithFederation, until, writeJson } from './fixtures/federation-sandbox.mjs'

const out = path.resolve(process.argv[2])

async function verifyRelay(api, primary, secondary, projectDir) {
  const { task: parent } = await api('tasks', { title: 'Paired Council', projectDir })
  const members = [{ nodeId: 'local', agent: 'claude' }, { nodeId: remoteNode, agent: 'pi' }]
  const { task } = await api('tasks', {
    title: 'Pass the first speaker’s findings to the paired node', parentId: parent.id,
    status: 'todo', gateMode: 'manual', councilConfig: { mode: 'relay', members },
  })
  const route = 'tasks/' + task.id
  await api(route + '/release', {})
  const finished = await until(async () => {
    const { tasks } = await api('tasks/' + parent.id + '/dag')
    return tasks.find(row => row.id === task.id && row.status === 'in_review')
  }, 'both Council speakers to finish')
  const checkpoint = JSON.parse(finished.checkpoint_json)
  assert.equal(checkpoint.finished, true)
  assert.equal(checkpoint.pending, null)
  const { runs } = await api(route + '/runs')
  assert.deepEqual(runs.map(run => ({ nodeId: run.node_id, agent: run.agent })), members)
  assert.ok(runs.every(run => run.role === 'council' && run.status === 'completed'))
  assert.deepEqual(checkpoint.completed.map(entry => [entry.runId, entry.lineId, entry.member]),
    runs.map(run => [run.id, run.line_id, run.agent]))
  const [first, second] = runs
  assert.ok(Date.parse(first.completed_at) <= Date.parse(second.started_at))
  const [localMessages, pairedLine] = await Promise.all([
    primary.call('conversations.messages', { id: first.line_id }),
    primary.call('conversations.get', { id: second.line_id }),
  ])
  assert.equal(pairedLine.nodeId, remoteNode)
  const remoteMessages = await secondary.call('conversations.messages', { id: pairedLine.remoteId })
  const firstReply = localMessages.findLast(row => row.role === 'assistant' && row.complete)?.text
  assert.ok(firstReply)
  assert.equal(firstReply, checkpoint.completed[0].text)
  const secondAsk = remoteMessages.find(row => row.role === 'user')?.text
  assert.ok(secondAsk?.includes('speaker 2/2') && secondAsk.includes('1. claude\n' + firstReply))
  const secondReply = remoteMessages.findLast(row => row.role === 'assistant' && row.complete)?.text
  // The sandbox Pi echoes its native input, independently confirming receipt of the relay.
  assert.ok(secondReply?.includes(firstReply))
  assert.equal(checkpoint.completed[1].text, secondReply.slice(-8_000))
  return { taskId: task.id, finalStatus: finished.status, runs, checkpoint, remoteOwnerLine: pairedLine.remoteId, secondAsk }
}

await runWithFederation(out, async ({ a, b }) => {
  const [primary, secondary] = await Promise.all([connectRpc(a.wsUrl), connectRpc(b.wsUrl)])
  const token = randomBytes(32).toString('hex')
  const store = openStore(path.join(a.scratchDir, 'state.sqlite'))
  const server = createBridgeServer({ store, config: { token, conclaveHome: a.home, vaultDir: path.join(a.scratchDir, 'vaults'),
    workspaceRoots: [b.sampleRepo], conclaveUrl: new URL(a.url).origin, conclaveToken: a.token } })
  try {
    await primary.call('nodes.save', nodeInput(b))
    await until(async () => (await primary.call('nodes.testConnection', { id: remoteNode })).status === 'online', 'paired node')
    for (const client of [primary, secondary]) {
      const setup = await client.call('projects.config', { path: b.sampleRepo })
      if (setup && !setup.trusted) await client.call('projects.trustConfig', { path: setup.path, hash: setup.hash })
    }
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    async function api(endpoint, body) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${endpoint}`, {
        method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await response.json()
      assert.ok(response.ok, `${endpoint}: ${JSON.stringify(data)}`)
      return data
    }
    const { task } = await api('tasks', { title: 'Paired worktree', nodeId: remoteNode, agent: 'pi',
      projectDir: b.sampleRepo, useWorktree: true, description: 'Review in an isolated remote checkout.' })
    const route = 'tasks/' + task.id
    const { lineId } = await api(route + '/dispatch', {})
    const line = await primary.call('conversations.get', { id: lineId })
    assert.equal(line.nodeId, remoteNode)
    assert.notEqual(line.workspacePath, b.sampleRepo)
    const impl = await until(async () => {
      const [run] = (await api(route + '/runs')).runs
      return run.status === 'completed' && run
    }, 'remote worktree completed')
    assert.equal(impl.node_id, remoteNode)
    assert.ok(impl.commit_from && impl.commit_to)
    const stored = (await secondary.call('conversations.list', {})).find(row => row.origin?.externalId === 'bridge:task:' + task.id)
    assert.equal(stored.workspacePath, line.workspacePath)
    const index = await secondary.call('lines.index', { id: stored.id })
    assert.equal(await readFile(index.indexPath, 'utf8'), index.content)
    assert.equal(JSON.parse(impl.usage_json).turns, index.usage.turns)
    const result = await api(route + '/review', { nodeId: 'local', agent: 'claude' })
    const review = await until(async () => (await api(route + '/runs')).runs.find(row => row.line_id === result.lineId && row.status === 'completed'), 'cross-node reviewer')
    const reviewIndex = await primary.call('lines.index', { id: review.line_id })
    assert.ok(reviewIndex.content.includes(impl.commit_from + '..' + impl.commit_to))
    assert.ok(reviewIndex.content.includes(index.indexPath))
    await api(route + '/send-fixes', { note: 'Verify these changes in the remote implementation.' })
    await until(async () => (await secondary.call('lines.index', { id: stored.id })).workCount === 2, 'feedback on original remote line')
    const reviewed = await until(async () => (await api('tasks')).tasks.find(row => row.id === task.id && row.status === 'in_review'), 'remote fixes settled')
    const council = await verifyRelay(api, primary, secondary, b.sampleRepo)
    await writeJson(path.join(out,'bridge-federation-result.json'), { taskId: task.id, remoteLine: lineId, ownerLine: stored.id, impl, review,
      summaryFile: index.indexPath, remoteFixWorkCount: 2, finalStatus: reviewed.status, distinctDaemons: a.daemonPid !== b.daemonPid, council })
  } finally {
    server.stopEvents()
    await new Promise(resolve => server.close(resolve))
    await server.stopAutopilot()
    store.close()
    primary.close()
    secondary.close()
  }
})
console.log('Bridge paired-node worktree, review, fixes and Council relay passed · ' + out)
