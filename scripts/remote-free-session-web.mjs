import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { connectRpc } from '../packages/protocol/src/client.ts'
import {
  nodeInput, otherSpace, remoteNode, runWithFederation, saveOtherSpace, until, writeJson
} from '../.agents/skills/verify-conclave/scripts/fixtures/federation-sandbox.mjs'
import { sandboxEnvironment } from '../.agents/skills/verify-conclave/scripts/fixtures/sandbox-environment.mjs'
import { withPreviewForward } from '../.agents/skills/verify-conclave/scripts/fixtures/ssh-preview-forward.mjs'

const evidence = path.resolve(process.argv[2] ?? await mkdtemp(path.join(tmpdir(), 'conclave-remote-free-session-')))
const python = process.argv[3] ?? 'python3'
const driver = fileURLToPath(new URL('./remote-free-session-web.py', import.meta.url))
const isolateDisks = process.argv.includes('--isolate-disks')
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

async function verifyPair({ a, b, resume }, transport) {
  const primary = await connectRpc(a.wsUrl)
  const secondary = await connectRpc(b.wsUrl)
  try {
    assert.ok(primary.features.includes('remote-node-workspace'))
    await saveOtherSpace(primary)
    assert.ok(primary.features.includes('remote-file-preview'))
    await primary.call('nodes.save', { ...nodeInput(b), transport })
    const connection = await primary.call('nodes.inspect', { id: remoteNode })
    assert.equal(connection.status, 'online')
    if (transport.sshTarget) assert.equal(connection.tunnelState, 'active')
    const home = await realpath(sandboxEnvironment(b.home).HOME)
    const repo = await realpath(b.sampleRepo)
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    await writeFile(path.join(repo, file), 'This marker exists on the secondary only.\n')
    git('add', '--', file)
    git('commit', '-m', 'Add remote file mention fixture')
    git('branch', branch)

    const filename = 'remote shot.png'
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAYAAABU1PscAAAAcElEQVR42u3YsQ3AIAxE0Rsh01IwcxSxAYxAFIyMnV9ca93rbOt+Wo8cAQAAwHbgVcs0RwLeFN8BkVd5K4Q8y1sg5F1+FaETyq8g/gnYUf4rAgAAAAAAAGCVCAkIv42muAdSXGQpbuIUXwkeWwCCZgCsBqlMVoyWpgAAAABJRU5ErkJggg==', 'base64')
    await writeFile(path.join(repo, filename), png)
    // The same absolute path resolves inside each Core’s own sample repository on Linux.
    const shot = path.join(process.platform === 'linux' && !isolateDisks ? '/proc/self/cwd' : repo, filename)
    const shotUrl = pathToFileURL(shot)
    const notes = path.join(repo, 'Preview.md')
    await writeFile(notes, `![Relative thumbnail](./remote%20shot.png)\n\n![Absolute thumbnail](${shotUrl.href})\n\n[Open image](./remote%20shot.png)\n`)
    const report = path.join(repo, 'Preview.html')
    await writeFile(report, '<h1>Remote preview report</h1>')
    const markdown = [reply, `[shot.png](${shotUrl.href})`, `![shot](${shotUrl.pathname})`, `[Preview notes](${pathToFileURL(notes).href})`].join('\n\n')
    const frames = []
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }
    for (const [id, name, input, content] of [
      ['capture', 'mcp__playwright__browser_take_screenshot', {}, [picture]],
      ['read', 'Read', { file_path: shot }, [picture]],
      ['preview', 'mcp__conclave__show_preview', { path: shot }, 'Preview ready'],
      ['report', 'mcp__conclave__show_preview', { path: report, title: 'Remote report' }, 'Preview ready']
    ]) {
      frames.push({ type: 'assistant', message: { id, content: [{ type: 'tool_use', id, name, input }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })
    }
    await writeJson(path.join(b.scratchDir, 'claude-config', 'reply.json'), { text: markdown, frames })
    const preview = new URL('/api/preview', a.url)
    preview.searchParams.set('path', shot)
    const options = { headers: { Authorization: 'Bearer ' + a.token } }
    if (process.platform === 'linux' || isolateDisks) assert.equal((await fetch(preview, options)).status, 404)
    preview.searchParams.set('nodeId', remoteNode)
    const head = await fetch(preview, { ...options, method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(png.length))
    assert.equal((await head.arrayBuffer()).byteLength, 0)
    const served = await fetch(preview, options)
    assert.equal(served.status, 200)
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png)
    const createdPath = path.join(home, folder)
    await runBrowser({
      url: a.url, primaryPort: a.port, scope, remoteToken: b.token, otherSpaceId: otherSpace.id,
      home, repo, branch, file, folder, createdPath, prompts, reply, shot, filename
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
    assert.equal(transcript.items.filter(item => item.kind === 'assistant' && item.text === markdown).length, 2)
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
    const [toolImage] = transcript.items.find(item => item.kind === 'tool' && item.name === 'mcp__playwright__browser_take_screenshot').images
    const readTool = await primary.call('attachments.read', { ...scope, id: toolImage.id, offset: 0, length: png.length })
    assert.deepEqual(Buffer.from(readTool.data, 'base64'), png)
    await assert.rejects(primary.call('attachments.stat', { id: toolImage.id }), /attachment-not-found|no image/)
    const initial = userItems.find(item => item.text.startsWith(prompts[0]))
    assert.ok(initial.references?.some(({ target }) => target.kind === 'file' && target.path === path.join(repo, file)))
    assert.deepEqual(await primary.call('conversations.list', { spaceId: otherSpace.id }), [])
    for (const [name, node, client] of [['secondary', b, secondary], ['primary', a, primary]]) {
      process.kill(node.corePid, 'SIGTERM')
      await client.closed
      const restarted = await resume(name)
      assert.equal(restarted.daemonPid, node.daemonPid)
      assert.notEqual(restarted.corePid, node.corePid)
      if (name === 'primary') options.headers.Authorization = 'Bearer ' + restarted.token
      await until(async () => {
        const response = await fetch(preview, options)
        return response.status === 200 && Buffer.from(await response.arrayBuffer()).equals(png)
      }, 'saved preview route after ' + name + ' restart')
    }
    readback = {
      id: conversation.id, remoteId: remoteRef.id, repo, branch, createdPath, attachmentIds, toolImageId: toolImage.id,
      preview: { shot, localMissing: process.platform === 'linux' || isolateDisks, isolateDisks, bytes: png.length,
        transport: transport.sshTarget ? 'ssh' : 'direct', restarted: ['secondary', 'primary'] }
    }
  } finally {
    primary.close()
    secondary.close()
  }
}

await runWithFederation(evidence, async pair => {
  const { b } = pair
  if (process.argv.includes('--ssh')) await withPreviewForward(b, transport => verifyPair(pair, transport))
  else await verifyPair(pair, nodeInput(b).transport)
}, { coreInSampleRepo: !isolateDisks, isolateDisks })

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
console.log('remote-free-session-web passed · folder browsing and creation · Git branch · file mention · reply, tool, attachment and Files images · reload, spaces and both Core restarts · ' + evidence)
