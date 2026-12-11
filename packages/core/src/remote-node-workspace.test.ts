import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { ATTACHMENT_CHUNK_BYTES, connectRpc, DEFAULT_SPACE_ID, PROTOCOL_VERSION, type GitTarget } from '@conclave/protocol'
import { readCoreEndpoint } from '@conclave/protocol/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { AttachmentUploads } from './attachment-uploads'
import { CoreNodeClient } from './core-node-client'
import { forwardAttachments } from './federated-attachments'

const rootUrl = new URL('../../../', import.meta.url)
const fixtureUrl = new URL('.agents/skills/verify-conclave/scripts/fixtures/', rootUrl)
const { sandboxEnvironment }: { sandboxEnvironment(home: string): NodeJS.ProcessEnv } =
  await import(new URL('sandbox-environment.mjs', fixtureUrl).href)
const { daemonLaunch }: { daemonLaunch(root: string, env: NodeJS.ProcessEnv): { command: string; args: string[] } } =
  await import(new URL('scripts/daemon-launch.mjs', rootUrl).href)
const closeProcesses: (() => Promise<void>)[] = []

function startProcess(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, {
    cwd, env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
  const ended = new Promise<void>(resolve => {
    child.once('close', () => resolve())
    child.once('error', error => { output += error.message })
  })
  closeProcesses.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    if (!await Promise.race([ended.then(() => true), delay(2000, false, { ref: false })])) {
      child.kill('SIGKILL')
      await ended
    }
  })
  return { ended, output: () => output }
}

async function startCore(cwd: string, coreHome: string, env = sandboxEnvironment(coreHome)) {
  const entry = fileURLToPath(new URL('./main.ts', import.meta.url))
  const { ended, output } = startProcess(process.execPath, ['--import', import.meta.resolve('tsx'), entry], cwd, {
    ...env, CONCLAVE_HOST: '127.0.0.1', CONCLAVE_PORT: '0'
  })
  const endpoint = await Promise.race([
    (async () => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const found = await readCoreEndpoint(coreHome)
        if (found) return found
        await delay(25, undefined, { ref: false })
      }
      throw new Error(`Core did not start:\n${output()}`)
    })(),
    ended.then(() => { throw new Error(`Core exited before startup:\n${output()}`) })
  ])
  const url = `http://127.0.0.1:${endpoint.port}`
  const client = await connectRpc(`ws://127.0.0.1:${endpoint.port}/?token=${endpoint.token}`)
  return { client, url, token: endpoint.token }
}

async function imageCapablePi(home: string) {
  const bin = join(home, 'bin')
  const source = await readFile(new URL('fake-pi.mjs', fixtureUrl), 'utf8')
  const shim = source.replace('let model = models[0]', `for (const entry of models) entry.input = ['text', 'image']\nlet model = models[0]`)
  if (shim === source) throw new Error('Expected fake Pi to initialize a selected model')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'pi'), shim, { mode: 0o755 })
  // A native quick command that only answers if it was given the peer's diff.
  await writeFile(join(bin, 'claude'), `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('2.1.0'); process.exit(0) }
if (process.argv.includes('stream-json')) process.exit(0)
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk
console.log(JSON.stringify({ result: prompt.includes('+peer commit-message marker') ? 'Update peer file' : 'Wrong workspace' }))
`, { mode: 0o755 })
  const env = sandboxEnvironment(home)
  const toolImage = join(home, 'tool-image.png')
  await writeFile(toolImage, pngAttachment(27, 21))
  return { ...env, CONCLAVE_FIXTURE_TOOL_IMAGE: toolImage, PATH: [bin, env.PATH ?? env.Path].filter(Boolean).join(delimiter) }
}

function pngAttachment(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const content = Buffer.concat([Buffer.from(type), data])
    const length = Buffer.alloc(4)
    const checksum = Buffer.alloc(4)
    length.writeUInt32BE(data.byteLength)
    checksum.writeUInt32BE(crc32(content))
    return Buffer.concat([length, content, checksum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const pixels = Buffer.alloc(height * (1 + width * 3))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 0 })), chunk('IEND', Buffer.alloc(0))
  ])
}

async function uploadImage(client: Awaited<ReturnType<typeof connectRpc>>, bytes: Buffer) {
  const { uploadId } = await client.call('attachments.begin', { size: bytes.byteLength })
  for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES) {
    await client.call('attachments.append', { uploadId, offset, data: bytes.subarray(offset, offset + ATTACHMENT_CHUNK_BYTES).toString('base64') })
  }
  return client.call('attachments.commit', { uploadId })
}

async function createRepo(cwd: string, role: 'primary' | 'peer') {
  const repo = join(cwd, 'project')
  const folder = `${role}-only`
  const relative = join(folder, 'marker.txt')
  const file = join(repo, relative)
  await mkdir(join(repo, folder), { recursive: true })
  const git = (...argv: string[]) => execFileSync('git', argv, { cwd: repo, encoding: 'utf8' }).trim()
  git('init', '-b', role)
  git('config', 'user.name', 'Conclave fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  git('config', 'core.hooksPath', join(repo, '.git', 'no-hooks'))
  await writeFile(file, `${role} baseline\n`)
  git('add', '--', relative)
  git('commit', '-m', `${role} baseline`)
  const base = git('rev-parse', 'HEAD')
  git('remote', 'add', 'origin', repo)
  git('update-ref', `refs/remotes/origin/${role}`, base)
  const text = `${role} second revision\n`
  await writeFile(file, text)
  git('commit', '-am', `${role} second revision`)
  return { repo, folder, relative, file, text, base, head: git('rev-parse', 'HEAD') }
}

describe('attachment forwarding transports', () => {
  it('streams an image through the peer upload store in bounded chunks', async () => {
    const home = await mkdtemp(join(tmpdir(), 'conclave-transfer-'))
    try {
      const peerDir = join(home, 'peer')
      await mkdir(peerDir)
      const local = new AttachmentStore(home)
      const uploads = new AttachmentUploads(new AttachmentStore(peerDir))
      const owner = { onClose: () => () => {} }
      const bytes = pngAttachment(512, 384)
      const { id, size } = await local.put(bytes)
      const offsets: number[] = []
      const received = await forwardAttachments(local, [id, id], {
        begin: async (size) => ({ uploadId: uploads.begin(owner, size) }),
        append: async ({ uploadId, offset, data }) => {
          offsets.push(offset)
          uploads.append(owner, uploadId, offset, data)
        },
        commit: (uploadId) => uploads.commit(owner, uploadId)
      })
      expect(received).toEqual([id])
      expect(size).toBeGreaterThan(ATTACHMENT_CHUNK_BYTES)
      expect(offsets).toEqual([0, ATTACHMENT_CHUNK_BYTES])
      await expect(readFile(join(peerDir, id))).resolves.toEqual(bytes)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('validates all attachments before opening an upload even when metadata is cached', async () => {
    const home = await mkdtemp(join(tmpdir(), 'conclave-transfer-'))
    try {
      const store = new AttachmentStore(home)
      const image = await store.put(pngAttachment(16, 12))
      const missing = await store.put(pngAttachment(24, 24))
      await rm(join(home, missing.id))
      let uploadCount = 0
      await expect(forwardAttachments(store, [image.id, missing.id], {
        begin: async () => { uploadCount += 1; return { uploadId: 'unexpected' } },
        append: async () => {},
        commit: async () => image
      })).rejects.toMatchObject({ reason: 'attachment-not-found' })
      expect(uploadCount).toBe(0)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('remote node workspace RPCs', () => {
  const nodeScope = { nodeId: 'peer', spaceId: 'peer-workspace' }
  let scratch: string
  let primary: Awaited<ReturnType<typeof startCore>>
  let peer: Awaited<ReturnType<typeof startCore>>
  let localRepo: Awaited<ReturnType<typeof createRepo>>
  let peerRepo: Awaited<ReturnType<typeof createRepo>>
  let localTarget: GitTarget
  let remoteTarget: GitTarget
  let peerTarget: GitTarget
  let peerEnvironment: NodeJS.ProcessEnv

  beforeAll(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'conclave-remote-workspace-')))
    const primaryCwd = join(scratch, 'primary-cwd')
    const peerCwd = join(scratch, 'peer-cwd')
    const peerHome = join(scratch, 'peer-core')
    const [local, remote] = await Promise.all([createRepo(primaryCwd, 'primary'), createRepo(peerCwd, 'peer')])
    localRepo = local
    peerRepo = remote
    peerEnvironment = await imageCapablePi(peerHome)
    const [primaryCore, peerCore] = await Promise.all([
      startCore(primaryCwd, join(scratch, 'primary-core')),
      startCore(peerCwd, peerHome, peerEnvironment)
    ])
    primary = primaryCore
    peer = peerCore
    const spaces = await primary.client.call('workbenchesV2.list', {})
    const defaultSpace = spaces.find(({ id }) => id === DEFAULT_SPACE_ID)
    if (!defaultSpace) throw new Error('Expected the default space')
    await primary.client.call('workbenchesV2.save', { ...defaultSpace, id: nodeScope.spaceId, name: 'Peer workspace' })
    const transport = { kind: 'core', url: peer.url } as const
    await primary.client.call('nodes.save', {
      id: nodeScope.nodeId, label: 'Peer', transport, token: peer.token, allowedSpaces: [nodeScope.spaceId]
    })
    await primary.client.call('nodes.save', { id: 'unpaired', label: 'Unpaired', transport })
    const localConversation = await primary.client.call('conversations.create', { agent: 'pi', deferStart: true, projectPaths: [localRepo.repo] })
    const remoteConversation = await primary.client.call('conversations.create', {
      agent: 'pi', deferStart: true, projectPaths: [peerRepo.repo], ...nodeScope
    })
    if (!remoteConversation.remoteId) throw new Error('Expected a federated conversation')
    localTarget = { kind: 'conversation', id: localConversation.id, project: localRepo.repo }
    remoteTarget = { kind: 'conversation', id: remoteConversation.id, project: peerRepo.repo }
    peerTarget = { ...remoteTarget, id: remoteConversation.remoteId }
  }, 30_000)

  afterAll(async () => {
    primary?.client.close()
    peer?.client.close()
    try {
      await Promise.all(closeProcesses.map(close => close()))
    } finally {
      // Agent discovery can finish writing its isolated profile as Core exits.
      if (scratch) await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it.each(['conversation', 'node'] as const)('lists, resolves, reads and writes files by %s', async (by) => {
    const { client } = primary
    const { repo, folder, relative, file, text } = peerRepo
    const scope = by === 'conversation'
      ? { conversationId: remoteTarget.id, nodeId: 'unpaired', spaceId: DEFAULT_SPACE_ID }
      : { roots: [repo], ...nodeScope }
    if (by === 'conversation') expect(remoteTarget.id).not.toBe(peerTarget.id)
    await expect(client.call('files.list', { ...scope, path: repo })).resolves.toMatchObject({
      entries: [{ name: folder, path: join(repo, folder), kind: 'directory' }], truncated: false
    })
    await expect(client.call('files.resolve', { ...scope, path: relative })).resolves.toEqual({ path: file, root: repo, relative, kind: 'file' })
    const read = await client.call('files.read', { ...scope, path: file })
    expect(read).toMatchObject({ kind: 'text', text })
    if (read.kind !== 'text' || read.mtimeMs === undefined) throw new Error('Expected a text file with a modification time')
    const changed = `${by} workspace edit\n`
    try {
      await expect(client.call('files.write', { ...scope, path: file, text: changed, expectedMtimeMs: read.mtimeMs - 1000 })).resolves.toEqual({
        kind: 'conflict', mtimeMs: read.mtimeMs
      })
      await expect(client.call('files.write', { ...scope, path: file, text: changed, expectedMtimeMs: read.mtimeMs })).resolves.toMatchObject({ kind: 'saved' })
      await expect(readFile(file, 'utf8')).resolves.toBe(changed)
    } finally {
      await writeFile(file, text)
    }
  })

  it('streams an authenticated peer preview and applies node and space admission before reading any file', async () => {
    const path = join(peerRepo.repo, 'preview #1.png')
    const bytes = pngAttachment(16, 12)
    await writeFile(path, bytes)
    try {
      const url = new URL('/api/preview', primary.url)
      url.search = new URLSearchParams({ ...nodeScope, path }).toString()
      const headers = { authorization: `Bearer ${primary.token}` }
      expect((await primary.client.call('system.hello', { protocolVersion: PROTOCOL_VERSION })).features).toContain('remote-file-preview')
      const head = await fetch(url, { method: 'HEAD', headers })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe(String(bytes.length))
      expect(await head.text()).toBe('')
      const get = await fetch(url, { headers })
      expect(get.status).toBe(200)
      expect(Buffer.from(await get.arrayBuffer())).toEqual(bytes)
      const nested = await fetch(url, { headers: { ...headers, 'X-Conclave-Federation': '1' } })
      expect(nested.status).toBe(403)
      expect(await nested.json()).toEqual({ error: 'nested-node-federation' })
      url.searchParams.delete('spaceId')
      expect((await fetch(url, { headers })).status).toBe(403)
      url.searchParams.set('nodeId', 'unknown')
      expect((await fetch(url, { headers })).status).toBe(404)
      url.searchParams.set('nodeId', 'unpaired')
      expect((await fetch(url, { headers })).status).toBe(503)
      url.search = new URLSearchParams({ ...nodeScope, path: join(peerRepo.repo, 'missing.png') }).toString()
      const missing = await fetch(url, { headers })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toEqual({ error: 'not-found' })
    } finally {
      await rm(path)
    }
  })

  it('requires a reachable remote Core for explicit node file scopes', async () => {
    const { client } = primary
    const { repo, relative, file } = peerRepo
    const scope = { nodeId: 'unpaired', spaceId: DEFAULT_SPACE_ID, roots: [repo] }
    const failure = { reason: 'node-credential-unavailable' }
    await expect(client.call('files.list', { ...scope, path: repo })).rejects.toMatchObject(failure)
    await expect(client.call('files.resolve', { ...scope, path: relative })).rejects.toMatchObject(failure)
    await expect(client.call('files.read', { ...scope, path: file })).rejects.toMatchObject(failure)
    await expect(client.call('files.write', { ...scope, path: file, text: 'unpaired edit\n', expectedMtimeMs: null })).rejects.toMatchObject(failure)
  })

  it('checks remote node access using the originating space', async () => {
    const scope = { ...nodeScope, spaceId: DEFAULT_SPACE_ID }
    const denied = { reason: 'node-not-in-space' }
    await expect(primary.client.call('files.list', { ...scope, roots: [peerRepo.repo], path: peerRepo.repo })).rejects.toMatchObject(denied)
    await expect(primary.client.call('fs.validatePath', { ...scope, path: peerRepo.repo })).rejects.toMatchObject(denied)
    await expect(primary.client.call('fs.createDirectory', { ...scope, path: join(peerRepo.repo, 'denied') })).rejects.toMatchObject(denied)
    await expect(primary.client.call('projects.branches', { ...scope, path: peerRepo.repo })).rejects.toMatchObject(denied)
  })

  it.each(['primary', 'peer'] as const)('creates directories on the %s Core', async (owner) => {
    const remotely = owner === 'peer'
    const scope = remotely ? nodeScope : {}
    const name = `created on ${owner}`
    const path = join('project', name, 'nested')
    const repo = remotely ? peerRepo.repo : localRepo.repo
    const otherRepo = remotely ? localRepo.repo : peerRepo.repo
    const resolved = join(repo, name, 'nested')
    try {
      await expect(primary.client.call('fs.createDirectory', { ...scope, path: ` ${path} ` })).resolves.toEqual({ path: resolved, created: true })
      await expect(primary.client.call('fs.createDirectory', { ...scope, path })).resolves.toEqual({ path: resolved, created: false })
      expect((await stat(resolved)).isDirectory()).toBe(true)
      await expect(stat(join(otherRepo, name))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(primary.client.call('fs.listDirectories', { ...scope, path: join('project', name) })).resolves.toMatchObject({
        directories: [{ name: 'nested', path: resolved, isGit: false }]
      })
    } finally {
      await rm(join(repo, name), { recursive: true, force: true })
    }
  })

  it('browses and searches the remote working directory', async () => {
    const { client } = primary
    const { repo, folder, relative } = peerRepo
    const project = 'project'
    const relFile = join(project, relative)
    await expect(client.call('fs.listDirectories', { ...nodeScope, path: '.' })).resolves.toMatchObject({
      directories: [{ name: project, path: repo, isGit: true }]
    })
    await expect(client.call('fs.validatePath', { ...nodeScope, path: join(project, folder) })).resolves.toEqual({
      valid: true, exists: true, isDirectory: true, isGit: false
    })
    await expect(client.call('projects.branches', { ...nodeScope, path: project })).resolves.toMatchObject({ git: true, branch: 'peer' })
    await expect(client.call('projects.findFile', { ...nodeScope, roots: [project], path: relative.replaceAll('\\', '/') })).resolves.toEqual([relFile])
    await expect(client.call('projects.searchFiles', { ...nodeScope, roots: [project], query: 'marker.txt' })).resolves.toEqual([
      { path: relFile, root: project, relative: `${folder}/marker.txt`, kind: 'file' }
    ])
  })

  it('inspects Git and records favorites on the conversation owner', async () => {
    const { client } = primary
    const { repo, relative, base, head } = peerRepo
    const file = relative.replaceAll('\\', '/')
    const ref = 'refs/heads/peer'
    const status = { directory: repo, branch: 'peer', head }
    await Promise.all([
      expect(client.call('git.status', remoteTarget)).resolves.toMatchObject(status),
      expect(client.call('git.history', { ...remoteTarget, ref, query: 'second' })).resolves.toMatchObject({ commits: [{ sha: head }], tips: [head] }),
      expect(client.call('git.detail', { ...remoteTarget, sha: head, parent: base })).resolves.toMatchObject({ commit: { sha: head }, parent: base, files: [{ path: file }] }),
      expect(client.call('git.containing', { ...remoteTarget, sha: head })).resolves.toEqual([{ name: 'peer', remote: false }]),
      expect(client.call('git.diff', { ...remoteTarget, base, sha: head, file })).resolves.toMatchObject({ diff: expect.stringContaining('+peer second revision') }),
      expect(client.call('git.compare', { ...remoteTarget, ref: 'refs/remotes/origin/peer', direct: true })).resolves.toMatchObject({
        base: head, target: base, ancestor: base, ahead: 1, behind: 0, commits: [{ sha: head, side: 'current' }]
      }),
      expect(client.call('git.outgoing', { ...remoteTarget, remote: 'origin', name: 'peer' })).resolves.toMatchObject({ commits: [{ sha: head }], total: 1, isNew: false })
    ])
    await expect(client.call('git.favorite', { ...remoteTarget, ref, favorite: true })).resolves.toEqual({ ok: true })
    await expect(peer.client.call('git.status', peerTarget)).resolves.toMatchObject({
      ...status, branches: expect.arrayContaining([expect.objectContaining({ ref, favorite: true })])
    })
    await expect(client.call('git.execute', { ...remoteTarget, action: { kind: 'tag', name: 'routed-tag', ref } })).resolves.toEqual({ state: 'done' })
    expect(execFileSync('git', ['rev-parse', 'refs/tags/routed-tag'], { cwd: repo, encoding: 'utf8' }).trim()).toBe(head)
    await expect(client.call('git.execute', { ...remoteTarget, kind: 'task', action: { kind: 'tag', name: 'retired-target', ref } })).rejects.toMatchObject({ reason: 'task-retired' })
  }, 20_000)

  it('generates a commit message using the peer model and working copy', async () => {
    const { file, text } = peerRepo
    await writeFile(file, 'peer commit-message marker\n')
    try {
      const native = await primary.client.call('conversations.create', { ...nodeScope, agent: 'claude', deferStart: true, projectPaths: [peerRepo.repo] })
      await expect(primary.client.call('git.commitMessage', { ...remoteTarget, id: native.id, model: 'haiku' })).resolves.toEqual({ message: 'Update peer file', model: 'haiku' })
    } finally {
      await writeFile(file, text)
    }
  }, 15_000)

  it.each([{}, { nodeId: 'local' }])('keeps local calls working with scope %j', async scope => {
    const { client } = primary
    const { repo, folder, relative, file, text, head } = localRepo
    await expect(client.call('files.read', { ...scope, roots: [repo], path: file })).resolves.toMatchObject({ kind: 'text', text })
    await expect(client.call('fs.listDirectories', { ...scope, path: '.' })).resolves.toMatchObject({ directories: [{ path: repo, isGit: true }] })
    await expect(client.call('fs.validatePath', { ...scope, path: join('project', folder) })).resolves.toMatchObject({ valid: true, isDirectory: true })
    await expect(client.call('projects.branches', { ...scope, path: 'project' })).resolves.toMatchObject({ git: true, branch: 'primary' })
    await expect(client.call('projects.findFile', { ...scope, roots: ['project'], path: 'marker.txt' })).resolves.toEqual([join('project', relative)])
    await expect(client.call('projects.searchFiles', { ...scope, roots: ['project'], query: 'marker.txt' })).resolves.toMatchObject([{ path: join('project', relative) }])
    await expect(client.call('git.status', localTarget)).resolves.toMatchObject({ git: true, head })
  }, 15_000)

  it('forwards images on submit and send and reads them from the owner Core', async () => {
    const repoRoot = fileURLToPath(rootUrl)
    const { command, args } = daemonLaunch(repoRoot, peerEnvironment)
    const daemon = startProcess(command, args, repoRoot, peerEnvironment)
    await Promise.race([
      expect.poll(async () => (await peer.client.call('system.nodeHealth', {})).daemon, { timeout: 8_000 }).toBe(true),
      daemon.ended.then(() => { throw new Error(`Peer daemon exited before startup:\n${daemon.output()}`) })
    ])
    const { client } = primary
    const draft = await client.call('conversations.create', {
      agent: 'pi', deferStart: true, projectPaths: [peerRepo.repo], ...nodeScope
    })
    if (!draft.remoteId) throw new Error('Expected a peer conversation')
    const peerId = draft.remoteId
    const firstBytes = pngAttachment(512, 384)
    const secondBytes = pngAttachment(16, 12)
    const first = await uploadImage(client, firstBytes)
    const second = await uploadImage(client, secondBytes)
    const notFound = { reason: 'attachment-not-found' }
    const missing = `${'a'.repeat(64)}.png`
    const submit = { id: draft.id, ref: randomUUID(), text: 'First message with an image' }
    await expect(client.call('conversations.submit', { ...submit, images: [first.id, missing] })).rejects.toMatchObject(notFound)
    await expect(peer.client.call('attachments.stat', { id: first.id })).rejects.toMatchObject(notFound)
    const initial = await client.call('conversations.submit', { ...submit, images: [first.id] })
    expect(initial).toMatchObject({ id: draft.id, initialMessage: { ref: submit.ref, images: [{ id: first.id }] } })
    await expect.poll(() => peer.client.call('conversations.get', { id: peerId }), { timeout: 12_000 }).toMatchObject({
      initialMessage: { phase: 'sent', ref: submit.ref }, chat: { turn: 'idle' }
    })

    const send = { id: draft.id, ref: randomUUID(), text: 'Follow-up message with an image' }
    await expect(client.call('conversations.send', { ...send, images: [second.id, missing] })).rejects.toMatchObject(notFound)
    await expect(peer.client.call('attachments.stat', { id: second.id })).rejects.toMatchObject(notFound)
    await expect(client.call('conversations.send', { ...send, images: [second.id] })).resolves.toEqual({ ok: true })
    const { items } = await peer.client.call('conversations.watchChat', { id: peerId })
    const userItems = items.filter(item => item.kind === 'user')
    expect(userItems).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: `u:${submit.ref}`, images: [expect.objectContaining({ id: first.id })] }),
      expect.objectContaining({ id: `u:${send.ref}`, images: [expect.objectContaining({ id: second.id })] })
    ]))
    const remoteChat = await client.call('conversations.watchChat', { id: draft.id })
    const tool = remoteChat.items.find(item => item.kind === 'tool' && item.name === 'mcp__playwright__screenshot')
    const screenshot = tool?.kind === 'tool' ? tool.images?.[0] : undefined
    expect(screenshot).toMatchObject({ width: 27, height: 21 })
    if (!screenshot) throw new Error('Expected a screenshot in the remote tool result')
    await expect(client.call('attachments.stat', { id: screenshot.id })).rejects.toMatchObject(notFound)
    const info = await client.call('attachments.stat', { ...nodeScope, id: screenshot.id })
    const { data } = await client.call('attachments.read', { ...nodeScope, id: screenshot.id, offset: 0, length: info.size })
    expect(Buffer.from(data, 'base64')).toEqual(pngAttachment(27, 21))
    for (const [image, expected] of [[first, firstBytes], [second, secondBytes]] as const) {
      await expect(peer.client.call('attachments.stat', { id: image.id })).resolves.toEqual(image)
      const chunks: Buffer[] = []
      for (let offset = 0; offset < image.size; offset += ATTACHMENT_CHUNK_BYTES) {
        const length = Math.min(ATTACHMENT_CHUNK_BYTES, image.size - offset)
        const { data } = await peer.client.call('attachments.read', { id: image.id, offset, length })
        chunks.push(Buffer.from(data, 'base64'))
      }
      expect(Buffer.concat(chunks)).toEqual(expected)
    }

    const peerBytes = pngAttachment(24, 24)
    const peerImage = await uploadImage(peer.client, peerBytes)
    await expect(client.call('attachments.stat', { id: peerImage.id })).rejects.toMatchObject(notFound)
    await expect(client.call('attachments.stat', { ...nodeScope, id: peerImage.id })).resolves.toEqual(peerImage)
    await expect(client.call('attachments.read', { ...nodeScope, id: peerImage.id, offset: 0, length: peerImage.size })).resolves.toEqual({
      data: peerBytes.toString('base64')
    })
  }, 30_000)

  it('rejects explicit nested node routing and ignores federated conversation routes on paired connections', async () => {
    const nested = new CoreNodeClient(primary.url, primary.token, () => {}, () => {})
    try {
      await expect(nested.call('files.list', { ...nodeScope, roots: [peerRepo.repo], path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('fs.validatePath', { ...nodeScope, path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('fs.createDirectory', { ...nodeScope, path: join(peerRepo.repo, 'nested') })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('projects.branches', { ...nodeScope, path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('files.read', { conversationId: remoteTarget.id, path: peerRepo.file })).rejects.toMatchObject({ reason: 'conversation-not-found' })
      await expect(nested.call('git.status', remoteTarget)).rejects.toMatchObject({ reason: 'conversation-not-found' })
      await expect(nested.call('files.read', { nodeId: 'local', roots: [localRepo.repo], path: localRepo.file })).resolves.toMatchObject({ kind: 'text', text: localRepo.text })
    } finally {
      nested.close()
    }
  })
})
