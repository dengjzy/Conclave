import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectRpc } from '../packages/protocol/src/client.ts'
import {
  nodeInput, otherSpace, remoteNode, runWithFederation, saveOtherSpace, writeJson
} from '../.agents/skills/verify-conclave/scripts/fixtures/federation-sandbox.mjs'
import { sandboxEnvironment } from '../.agents/skills/verify-conclave/scripts/fixtures/sandbox-environment.mjs'

const evidence = path.resolve(process.argv[2] ?? await mkdtemp(path.join(tmpdir(), 'conclave-remote-free-session-')))
const python = process.argv[3] ?? 'python3'
const driver = fileURLToPath(new URL('./remote-free-session-web.py', import.meta.url))
const scope = { nodeId: remoteNode, spaceId: 'default' }
const branch = 'remote-draft-branch'
const file = 'remote-draft-marker.txt'
const folder = 'Created in remote draft'
const prompts = ['Inspect the peer draft file', 'Verify the remote follow-up image']
const reply = 'Fake Claude sandbox response.'
const json = async file => JSON.parse(await readFile(file, 'utf8'))
let readback

function runBrowser(config) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [driver, '--out', evidence], { stdio: ['pipe', 'inherit', 'inherit'] })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`Remote free session browser journey exited with ${code ?? signal}`))
    })
    child.stdin.once('error', reject)
    child.stdin.end(JSON.stringify(config))
  })
}

await runWithFederation(evidence, async ({ a, b }) => {
  const primary = await connectRpc(a.wsUrl)
  const secondary = await connectRpc(b.wsUrl)
  try {
    assert.ok(primary.features.includes('remote-node-workspace'))
    await saveOtherSpace(primary)
    await primary.call('nodes.save', nodeInput(b))
    assert.equal((await primary.call('nodes.inspect', { id: remoteNode })).status, 'online')
    const home = await realpath(sandboxEnvironment(b.home).HOME)
    const repo = await realpath(b.sampleRepo)
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    await writeFile(path.join(repo, file), 'This marker exists on the secondary only.\n')
    git('add', '--', file)
    git('commit', '-m', 'Add remote file mention fixture')
    git('branch', branch)

    const createdPath = path.join(home, folder)
    await runBrowser({
      url: a.url, primaryPort: a.port, scope, remoteToken: b.token, otherSpaceId: otherSpace.id,
      home, repo, branch, file, folder, createdPath, prompts, reply
    })
    assert.ok((await stat(createdPath)).isDirectory())
    assert.equal(git('branch', '--show-current'), branch)

    const rows = await primary.call('conversations.list', scope)
    assert.equal(rows.length, 1)
    const [conversation] = rows
    assert.ok(conversation.remoteId && conversation.remoteId !== conversation.id)
    assert.equal(conversation.workspacePath, repo)
    const remoteRef = { id: conversation.remoteId }
    assert.equal((await secondary.call('conversations.get', remoteRef)).workspacePath, repo)

    const transcript = await secondary.call('conversations.watchChat', remoteRef)
    assert.equal(transcript.items.filter(item => item.kind === 'assistant' && item.text === reply).length, 2)
    const userItems = transcript.items.filter(item => item.kind === 'user')
    const attachmentIds = []
    for (const [index, prompt] of prompts.entries()) {
      const user = userItems.find(item => item.text.startsWith(prompt))
      assert.equal(user?.images.length, 1)
      const [{ id, width, height }] = user.images
      assert.deepEqual({ width, height }, { width: 12, height: 12 })
      const image = await readFile(path.join(evidence, `message-${index + 1}.png`))
      const info = await secondary.call('attachments.stat', { id })
      const bytes = await secondary.call('attachments.read', { id, offset: 0, length: info.size })
      assert.deepEqual(Buffer.from(bytes.data, 'base64'), image)
      attachmentIds.push(id)
    }
    assert.equal(new Set(attachmentIds).size, 2)
    const initial = userItems.find(item => item.text.startsWith(prompts[0]))
    assert.ok(initial.references?.some(({ target }) => target.kind === 'file' && target.path === path.join(repo, file)))
    assert.deepEqual(await primary.call('conversations.list', { spaceId: otherSpace.id }), [])
    readback = { id: conversation.id, remoteId: remoteRef.id, repo, branch, createdPath, attachmentIds }
  } finally {
    primary.close()
    secondary.close()
  }
})

const primary = await json(path.join(evidence, 'primary', 'db-and-git-snapshot.json'))
const secondary = await json(path.join(evidence, 'secondary', 'db-and-git-snapshot.json'))
const route = primary.database.tables.federated_routes.rows.find(row => row.id === readback.id)
assert.equal(route?.remote_id, readback.remoteId)
assert.equal(route.node_id, scope.nodeId)
assert.equal(route.space_id, scope.spaceId)
assert.ok(secondary.database.tables.conversations.rows.some(row => row.id === readback.remoteId && row.workspace_path === readback.repo))
const messages = secondary.database.tables.conversation_messages.rows.filter(row => row.conversation_id === readback.remoteId && row.role === 'user')
assert.equal(messages.length, 2)
// The SQLite message index stores display text; attachment IDs live in chat items and were checked over RPC.
for (const prompt of prompts) assert.ok(messages.some(row => row.text.startsWith(prompt) && row.text.includes('附了 1 张图片')))
await writeJson(path.join(evidence, 'readback.json'), { ok: true, ...readback })
console.log('remote-free-session-web passed · folder browsing and creation · Git branch · file mention · two image turns · reload and spaces · ' + evidence)
