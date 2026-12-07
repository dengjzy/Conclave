import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { connectRpc, DEFAULT_SPACE_ID, type GitTarget, type ModelProviderInput } from '@conclave/protocol'
import { readCoreEndpoint } from '@conclave/protocol/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CoreNodeClient } from './core-node-client'

const fixtureUrl = new URL('../../../.agents/skills/verify-conclave/scripts/fixtures/', import.meta.url)
const { sandboxEnvironment }: { sandboxEnvironment(home: string): NodeJS.ProcessEnv } =
  await import(new URL('sandbox-environment.mjs', fixtureUrl).href)
const { startModelEndpoint }: { startModelEndpoint(): Promise<{
  provider: ModelProviderInput
  requests: { prompt: string; model: string; stream: boolean }[]
  close(): Promise<void>
}> } = await import(new URL('federation-model.mjs', fixtureUrl).href)

const closeCore: (() => Promise<void>)[] = []

async function startCore(cwd: string, coreHome: string) {
  const entry = fileURLToPath(new URL('./main.ts', import.meta.url))
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), entry], {
    cwd, env: { ...sandboxEnvironment(coreHome), CONCLAVE_HOST: '127.0.0.1', CONCLAVE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
  const ended = new Promise<void>(resolve => {
    child.once('close', () => resolve())
    child.once('error', error => { output += error.message })
  })
  closeCore.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    if (!await Promise.race([ended.then(() => true), delay(2000, false, { ref: false })])) {
      child.kill('SIGKILL')
      await ended
    }
  })

  const endpoint = await Promise.race([
    (async () => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        const found = await readCoreEndpoint(coreHome)
        if (found) return found
        await delay(25, undefined, { ref: false })
      }
      throw new Error(`Core did not start:\n${output}`)
    })(),
    ended.then(() => { throw new Error(`Core exited before startup:\n${output}`) })
  ])
  const url = `http://127.0.0.1:${endpoint.port}`
  const client = await connectRpc(`ws://127.0.0.1:${endpoint.port}/?token=${endpoint.token}`)
  return { client, url, token: endpoint.token }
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

describe('remote node workspace RPCs', () => {
  const nodeScope = { nodeId: 'peer', spaceId: 'peer-workspace' }
  let scratch: string
  let primary: Awaited<ReturnType<typeof startCore>>
  let peer: Awaited<ReturnType<typeof startCore>>
  let localRepo: Awaited<ReturnType<typeof createRepo>>
  let peerRepo: Awaited<ReturnType<typeof createRepo>>
  let model: Awaited<ReturnType<typeof startModelEndpoint>>
  let localTarget: GitTarget
  let remoteTarget: GitTarget
  let peerTarget: GitTarget

  beforeAll(async () => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'conclave-remote-workspace-')))
    const primaryCwd = join(scratch, 'primary-cwd')
    const peerCwd = join(scratch, 'peer-cwd')
    const [local, remote] = await Promise.all([createRepo(primaryCwd, 'primary'), createRepo(peerCwd, 'peer')])
    localRepo = local
    peerRepo = remote
    const [primaryCore, peerCore] = await Promise.all([
      startCore(primaryCwd, join(scratch, 'primary-core')),
      startCore(peerCwd, join(scratch, 'peer-core'))
    ])
    primary = primaryCore
    peer = peerCore
    model = await startModelEndpoint()
    const provider = await peer.client.call('modelProviders.save', model.provider)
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
      agent: 'pi', modelProvider: provider.id, deferStart: true, projectPaths: [peerRepo.repo], ...nodeScope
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
      await Promise.all([...closeCore.map(close => close()), model?.close()])
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true })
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
    await expect(primary.client.call('projects.branches', { ...scope, path: peerRepo.repo })).rejects.toMatchObject(denied)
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
      await expect(primary.client.call('git.commitMessage', remoteTarget)).resolves.toEqual({ message: 'ok', model: model.provider.smallModel })
      expect(model.requests).toEqual([{ model: model.provider.smallModel, prompt: expect.stringContaining('+peer commit-message marker'), stream: false }])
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

  it('rejects explicit nested node routing and ignores federated conversation routes on paired connections', async () => {
    const nested = new CoreNodeClient(primary.url, primary.token, () => {}, () => {})
    try {
      await expect(nested.call('files.list', { ...nodeScope, roots: [peerRepo.repo], path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('fs.validatePath', { ...nodeScope, path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('projects.branches', { ...nodeScope, path: peerRepo.repo })).rejects.toMatchObject({ reason: 'nested-node-federation' })
      await expect(nested.call('files.read', { conversationId: remoteTarget.id, path: peerRepo.file })).rejects.toMatchObject({ reason: 'conversation-not-found' })
      await expect(nested.call('git.status', remoteTarget)).rejects.toMatchObject({ reason: 'conversation-not-found' })
      await expect(nested.call('files.read', { nodeId: 'local', roots: [localRepo.repo], path: localRepo.file })).resolves.toMatchObject({ kind: 'text', text: localRepo.text })
    } finally {
      nested.close()
    }
  })
})
