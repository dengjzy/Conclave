import { pathEnvKey } from './runtime-path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  LineEntryResult, LineExitPayload, PROCESS_OWNER_ENV, PROTOCOL_VERSION, peerCliActive, processOwner,
  type ConversationMessage, type LineEntryRequest
} from '@conclave/protocol'
import { loadExitActions, runLineExit, scanLineInbox } from './line-bridge'
import { syncLineIndex } from './line-index'

import { coreFixtureToken as token, openCore, post } from '../test/core-rpc-fixture'

describe('line bridge', () => {
  let root: string
  let home: string
  let workspace: string
  let core: ReturnType<typeof openCore>

  const entry = (options: Partial<LineEntryRequest> = {}): LineEntryRequest => ({ dir: workspace, agent: 'claude', ...options })
  const git = (...args: string[]) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' }).trim()
  const peerSpawn = (id: string) => core.daemon.spawns.findLast((spawn) =>
    spawn.env?.[PROCESS_OWNER_ENV] === processOwner({ kind: 'conversation', id }))
  const launch = async (id: string) => {
    const text = 'Reply to this exact prompt.'
    await core.rpc('conversations.submit', { id, ref: randomUUID(), text })
    await expect.poll(() => core.conversations.messages(id).filter((message) => message.role === 'assistant').at(-1)?.text, { timeout: 5000 })
      .toBe(`echo: ${text}`)
    return peerSpawn(id)
  }
  const launchArgs = (args: string[] | undefined) => args?.filter((arg, index) => arg !== '--append-system-prompt' && args[index - 1] !== '--session-id' && args[index - 1] !== '--append-system-prompt')
  // What the start told the agent once, in its system prompt rather than the chat.
  const instructions = (args: string[] | undefined) => {
    if (!args) return null
    const at = args.indexOf('--append-system-prompt')
    return at < 0 ? null : args[at + 1] ?? null
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-line-bridge-')))
    home = path.join(root, 'home')
    workspace = path.join(root, 'workspace')
    mkdirSync(path.join(home, 'attachments'), { recursive: true })
    mkdirSync(workspace)
    core = openCore(home)
  })

  afterEach(async () => {
    try { await core.close() }
    finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('writes a thin index of verbatim asks and links to complete work records', async () => {
    const origin = { source: 'bridge://fixture', externalId: 'fixture:1' }
    const { conversation } = await core.rpc('lines.create', entry({ title: 'Thin index', origin }))
    const ask = 'Check the workspace.\n\n  Keep the indentation.  '
    const work = `Checked the workspace.\n\n${'Full implementation detail lives here. '.repeat(100)}\nFinal line.`
    const stageId = randomUUID()
    const message = (sequence: number, role: ConversationMessage['role'], text: string, complete = true): ConversationMessage => ({
      sequence, role, text, complete, conversationId: conversation.id, stageId, agent: 'claude',
      eventKey: String(sequence), createdAt: 1796650000000 + sequence
    })
    const snapshot = await syncLineIndex(conversation, [
      message(1, 'user', ask),
      message(2, 'assistant', work),
      message(3, 'user', 'Check the second change.'),
      message(4, 'assistant', 'Streaming incomplete work.', false)
    ], 'main', { models: new Map([[stageId, 'fixture-model']]) })

    expect(snapshot.workCount).toBe(1)
    expect(snapshot.indexPath).toBe(path.join(workspace, '.conclave', 'lines', `${snapshot.slug}.md`))
    expect(readFileSync(snapshot.indexPath, 'utf8')).toBe(snapshot.content)
    expect(parseYaml(snapshot.content.split('---\n')[1] ?? '')).toMatchObject({
      id: conversation.id, title: 'Thin index', node: 'local', branch: 'main', origin
    })
    expect(snapshot.content).toContain(ask)
    expect(snapshot.content).toContain('Check the second change.')
    expect(snapshot.content).toContain(`../works/${snapshot.slug}/work-1.md`)
    expect(snapshot.content).toContain('Checked the workspace.')
    expect(snapshot.content).not.toContain('Streaming incomplete work.')
    expect(snapshot.content.length).toBeLessThan(work.length / 3)
    const full = readFileSync(path.join(snapshot.worksDir, 'work-1.md'), 'utf8')
    expect(full).toContain(work)
    expect(parseYaml(full.split('---\n')[1] ?? '')).toMatchObject({
      agent: 'claude', model: 'fixture-model', timestamp: 1796650000002
    })

    const missing = path.join(root, 'missing-workspace')
    const unavailable = await syncLineIndex({ ...conversation, workspacePath: missing }, [])
    expect(unavailable.content).toContain(conversation.id)
    expect(() => readFileSync(unavailable.indexPath)).toThrow()
  })

  it('authenticates POST /api/lines, deduplicates concurrent intake and preserves an unsent draft on restart', async () => {
    const entryFile = '.conclave/inbox/entry.md'
    mkdirSync(path.dirname(path.join(workspace, entryFile)), { recursive: true })
    writeFileSync(path.join(workspace, entryFile), '# Workspace details\n')
    const origin = { source: 'bridge://fixture', externalId: 'fixture:2', url: 'https://example.test/intake/2' }
    const input = entry({ title: 'Intake line', entryFile, origin, autoStart: false, nodeId: 'local', permissionMode: 'ask' })
    const body = JSON.stringify(input)
    expect((await post(core.http, body)).status).toBe(401)
    expect((await post(core.http, body, 'invalid')).status).toBe(401)
    expect((await post(core.http, '{', token)).status).toBe(400)
    expect((await post(core.http, JSON.stringify({ dir: '' }), token)).status).toBe(400)
    expect(core.conversations.listAll()).toEqual([])

    const responses = await Promise.all([post(core.http, body, token), post(core.http, body, token)])
    const created = responses.find((response) => response.status === 201)
    const duplicate = responses.find((response) => response.status === 200)
    expect(created).toBeDefined()
    expect(duplicate).toBeDefined()
    const { conversation, deduplicated } = LineEntryResult.parse(JSON.parse(created?.body ?? ''))
    expect(deduplicated).toBe(false)
    expect(conversation).toMatchObject({
      title: 'Intake line', workspacePath: workspace, projectPaths: [workspace], origin, sessionId: null, draftText: entryFile
    })
    expect(conversation.initialMessage).toBeUndefined()
    expect(LineEntryResult.parse(JSON.parse(duplicate?.body ?? ''))).toMatchObject({ conversation: { id: conversation.id }, deduplicated: true })
    expect(core.daemon.spawns).toHaveLength(0)
    expect(core.conversations.listAll()).toHaveLength(1)

    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({ origin, draftText: entryFile })
    expect(await core.rpc('lines.create', input)).toMatchObject({ conversation: { id: conversation.id }, deduplicated: true })
    const archived = await core.rpc('conversations.setArchived', { id: conversation.id, archived: true })
    expect(archived.archivedAt).toBeTypeOf('number')
    const replacement = await core.rpc('lines.create', input)
    expect(replacement.deduplicated).toBe(false)
    expect(replacement.conversation.id).not.toBe(conversation.id)
  })

  it('persists isolated start options and references through HTTP and RPC', async () => {
    await core.close()
    core = openCore(home, { worktreeIsolation: true })
    git('init', '-b', 'main')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-m', 'base')
    const references = [path.join(root, 'notes')]
    mkdirSync(references[0]!)
    const catalogLine = await core.rpc('conversations.create', { agent: 'claude', projectPaths: [root] })
    await core.rpc('conversations.send', { id: catalogLine.id, text: 'List the catalog' })
    await expect.poll(() => core.rpc('conversations.chatCatalog', { agent: 'claude' })).toMatchObject({ models: expect.arrayContaining([expect.objectContaining({ id: 'sonnet' })]) })
    const options = entry({ model: 'sonnet', effort: 'high', branch: 'refs/heads/main', worktree: true, referencePaths: references, peerCliEnabled: true })
    expect((await post(core.http, JSON.stringify({ ...options, branch: '-invalid' }), token)).status).toBe(400)
    const created = await post(core.http, JSON.stringify(options), token)
    expect(created.status).toBe(201)
    const { conversation } = LineEntryResult.parse(JSON.parse(created.body))
    expect(conversation.workspacePath).not.toBe(workspace)
    expect(execFileSync('git', ['-C', conversation.workspacePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(git('rev-parse', 'HEAD'))
    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({
      workspacePath: conversation.workspacePath, referencePaths: references, peerCliEnabled: true, chatOptions: { model: 'sonnet', effort: 'high' }
    })
  })

  it('distinguishes cumulative turn totals from the latest request context', async () => {
    const { conversation: { id } } = await core.rpc('lines.create', entry())
    const index = () => core.rpc('lines.index', { id })
    expect((await index()).usage).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0, turns: 0, contextUsedTokens: null, contextWindowTokens: null })
    core.daemon.reply = (session, text) => {
      core.daemon.emit(session, { type: 'system', subtype: 'init', model: 'fixture[1m]' })
      core.daemon.emit(session, { type: 'assistant', message: {
        id: text, content: [{ type: 'text', text }], usage: { input_tokens: 12, cache_creation_input_tokens: 3, cache_read_input_tokens: 5 }
      } })
      core.daemon.emit(session, { type: 'result', subtype: 'success', result: text,
        usage: { input_tokens: 10, cache_read_input_tokens: 70, output_tokens: 30 },
        ...(text === 'second' ? { modelUsage: { 'fixture[1m]': { contextWindow: 400000 } } } : {})
      })
    }
    await core.rpc('conversations.submit', { id, ref: randomUUID(), text: 'first' })
    await expect.poll(async () => (await index()).usage).toEqual({
      inputTokens: 80, outputTokens: 30, totalTokens: 110, turns: 1, contextUsedTokens: 20, contextWindowTokens: null
    })
    await core.rpc('conversations.send', { id, text: 'second' })
    const usage = { inputTokens: 160, outputTokens: 60, totalTokens: 220, turns: 2, contextUsedTokens: 20, contextWindowTokens: 400000 }
    await expect.poll(async () => (await index()).usage).toEqual(usage)
    await core.rpc('conversations.stop', { id })
    await core.close()
    core = openCore(home)
    expect((await index()).usage).toEqual(usage)
  })

  it('submits a plain entry file and hands off only the index path and the user note', async () => {
    const entryFile = '.conclave/inbox/auto.md'
    mkdirSync(path.dirname(path.join(workspace, entryFile)), { recursive: true })
    writeFileSync(path.join(workspace, entryFile), 'The launcher does not read this into the prompt.')
    const { conversation } = await core.rpc('lines.create', entry({ entryFile, autoStart: true }))
    expect(conversation.initialMessage?.text).toBe(entryFile)
    await expect.poll(() => core.conversations.messages(conversation.id).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: entryFile },
      { role: 'assistant', text: `echo: ${entryFile}` }
    ])
    const workPath = path.join(workspace, '.conclave', 'works', conversation.id, 'work-1.md')
    await expect.poll(() => existsSync(workPath) && readFileSync(workPath, 'utf8')).toContain(`echo: ${entryFile}`)
    const snapshot = await core.rpc('lines.index', { id: conversation.id })
    expect(snapshot.workCount).toBe(1)
    expect(readFileSync(snapshot.indexPath, 'utf8')).toContain(entryFile)
    expect(readFileSync(path.join(snapshot.worksDir, 'work-1.md'), 'utf8')).toContain(`echo: ${entryFile}`)

    const note = 'Continue the workspace check.'
    const fresh = await core.rpc('conversations.handoff', {
      id: conversation.id, agent: 'claude', projectPaths: [workspace], note, stopRunning: false
    })
    expect(fresh.id).not.toBe(conversation.id)
    expect(fresh.initialMessage?.text).toBe(`${snapshot.indexPath}\n\n${note}`)
    await expect.poll(() => core.conversations.messages(fresh.id).find((message) => message.role === 'user')?.text)
      .toBe(`${snapshot.indexPath}\n\n${note}`)
  })

  it('registers file drops as drafts with stable origins', async () => {
    const inbox = path.join(workspace, '.conclave', 'inbox')
    mkdirSync(inbox, { recursive: true })
    writeFileSync(path.join(inbox, 'dropped.md'), '---\ntitle: Dropped entry\norigin: bridge://drop\nagent: claude\n---\n\nWork details.\n')
    writeFileSync(path.join(inbox, 'ignored.txt'), 'Not an entry.')
    const entries = await scanLineInbox(workspace)
    expect(entries).toHaveLength(1)
    const [request] = entries
    if (!request) throw new Error('Expected one inbox entry')
    expect(request).toMatchObject({
      title: 'Dropped entry', entryFile: '.conclave/inbox/dropped.md', dir: workspace,
      origin: { source: 'bridge://drop', externalId: expect.any(String) }, agent: 'claude', autoStart: false
    })
    expect(await scanLineInbox(workspace)).toEqual(entries)
    const { conversation } = await core.rpc('lines.create', request)
    expect(conversation).toMatchObject({ sessionId: null, draftText: request.entryFile, origin: request.origin })
    expect(await core.rpc('lines.create', request)).toMatchObject({ deduplicated: true, conversation: { id: conversation.id } })
  })

  it('loads exits and passes Git state and artifact paths to an argv-only child', async () => {
    expect(await loadExitActions(home)).toEqual([])
    const config = path.join(home, 'exits.json')
    writeFileSync(config, '{')
    expect(await loadExitActions(home)).toEqual([])
    writeFileSync(config, JSON.stringify({ actions: [{ kind: 'command', id: 'invalid', label: 'Invalid', command: [] }] }))
    expect(await loadExitActions(home)).toEqual([])

    const script = path.join(home, 'bridge callback.mjs')
    writeFileSync(script, `let payload = '';
for await (const chunk of process.stdin) payload += chunk;
process.stdout.write(JSON.stringify({ payload: JSON.parse(payload), arg: process.argv[2] }));`)
    const literal = '& echo literal'
    const action = { id: 'command', label: 'Run bridge', kind: 'command', command: [process.execPath, script, literal] } as const
    writeFileSync(config, JSON.stringify({ actions: [action] }))
    expect(await core.rpc('lines.exits', {})).toEqual([action])

    git('init', '-b', 'main')
    git('config', 'user.name', 'Line Bridge Tester')
    git('config', 'user.email', 'line-bridge@example.test')
    git('commit', '--allow-empty', '-m', 'start')
    const from = git('rev-parse', 'HEAD')
    const origin = { source: 'bridge://fixture', externalId: 'fixture:exit' }
    const { conversation } = await core.rpc('lines.create', entry({ origin }))
    git('commit', '--allow-empty', '-m', 'first')
    git('commit', '--allow-empty', '-m', 'second')
    const to = git('rev-parse', 'HEAD')

    const outcome = await core.rpc('lines.runExit', { id: conversation.id, actionId: action.id })
    expect(outcome).toMatchObject({ actionId: action.id, ok: true, status: 0 })
    const output = JSON.parse(outcome.output ?? '')
    expect(output.arg).toBe(literal)
    const payload = LineExitPayload.parse(output.payload)
    expect(payload).toMatchObject({
      event: 'line.exit', lineId: conversation.id, origin,
      location: { nodeId: 'local', dir: workspace, branch: 'main', commits: { from, to, count: 2 } }
    })
    expect(payload.timestamp).toBeGreaterThan(0)
    expect(path.isAbsolute(payload.artifacts.lineIndex)).toBe(false)
    expect(readFileSync(path.join(workspace, payload.artifacts.lineIndex), 'utf8')).toContain(conversation.id)
    expect(payload.artifacts.outputsDir).toMatch(/^\.conclave\/outputs\/[^/]+$/)
  })

  it('posts the exit payload with a stable idempotency key and returns the bridge link', async () => {
    const { conversation } = await core.rpc('lines.create', entry())
    const action = { id: 'webhook', label: 'Send to bridge', kind: 'webhook', url: 'https://example.test/exits' } as const
    const receipt = 'https://example.test/receipts/42'
    const delivered: Request[] = []
    const fetchExit: typeof fetch = async (input, init) => {
      delivered.push(new Request(input, init))
      return Response.json({ url: receipt }, { status: 202 })
    }
    const first = await runLineExit(action, conversation, [], { fetch: fetchExit })
    const second = await runLineExit(action, conversation, [], { fetch: fetchExit })
    expect(first).toMatchObject({ actionId: action.id, ok: true, status: 202, url: receipt })
    expect(second).toMatchObject({ actionId: action.id, ok: true, status: 202, url: receipt })
    expect(delivered).toHaveLength(2)
    const [posted, retried] = delivered
    expect(posted?.url).toBe(action.url)
    expect(posted?.method).toBe('POST')
    expect(posted?.headers.get('Content-Type')).toBe('application/json')
    const key = posted?.headers.get('Idempotency-Key')
    expect(key).toBeTruthy()
    expect(retried?.headers.get('Idempotency-Key')).toBe(key)
    expect(LineExitPayload.parse(await posted?.json())).toMatchObject({ event: 'line.exit', lineId: conversation.id })
  })

  it('defaults peer CLI on for ordinary conversations and off for Line entries and peer-created conversations', async () => {
    const options = { agent: 'claude' as const, projectPaths: [workspace], deferStart: true }
    const ordinary = await core.rpc('conversations.create', options)
    expect(ordinary.peerCliEnabled).toBeUndefined()
    expect(peerCliActive(ordinary)).toBe(true)
    const origin = { source: 'conclave://line', externalId: ordinary.id, label: 'Caller', nodeId: 'local' }
    const peer = await core.rpc('conversations.create', { ...options, origin })
    expect(peer.origin).toEqual(origin)
    expect(peer.lineEntry).toBeUndefined()
    expect(peerCliActive(peer)).toBe(false)

    const { conversation: line } = await core.rpc('lines.create', entry())
    expect(line.lineEntry).toBe(true)
    expect(peerCliActive(line)).toBe(false)

    const enabled = await launch(ordinary.id)
    const disabled = await launch(peer.id)
    const shimDir = path.join(home, 'bin')
    const shim = path.join(shimDir, process.platform === 'win32' ? 'conclave.cmd' : 'conclave')
    const cliEntry = realpathSync(new URL('../../../bin/conclave.mjs', import.meta.url))
    const key = pathEnvKey(process.env)
    const augmented = disabled?.env?.[key]?.split(path.delimiter) ?? []
    const inherited = (process.env[key] ?? '').split(path.delimiter).filter(Boolean)
    expect(augmented).toEqual(expect.arrayContaining(inherited))
    expect(enabled?.env).toMatchObject({
      CONCLAVE_HOME: home, CONCLAVE_CONVERSATION_ID: ordinary.id, CONCLAVE_BIN: cliEntry,
      [key]: [...augmented, shimDir].join(path.delimiter)
    })
    expect(enabled?.unsetEnv).toEqual(['CONCLAVE_PEER_TARGETS'])
    if (process.platform === 'win32') {
      expect(readFileSync(shim, 'utf8')).toContain(`"${cliEntry}" %*`)
    } else {
      expect(statSync(shimDir).mode & 0o777).toBe(0o700)
      expect(statSync(shim).mode & 0o777).toBe(0o755)
      expect(execFileSync(shim, ['--help'], { encoding: 'utf8' })).toContain('agents')
    }
    expect(disabled?.env?.CONCLAVE_BIN).toBeUndefined()
    expect(disabled?.unsetEnv).toEqual(['CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID', 'CONCLAVE_BIN', 'CONCLAVE_PEER_TARGETS'])
    expect(launchArgs(enabled?.args)).toEqual(launchArgs(disabled?.args))
    expect(instructions(enabled?.args)).toContain('You can delegate work to other agents or nodes using the conclave CLI')
    expect(instructions(enabled?.args)).toContain('Run conclave agents --all-nodes')
    // A peer-spawned child Line is not told how to spawn further ones.
    expect(instructions(disabled?.args)).toBeNull()

    expect(peerCliActive(await core.rpc('conversations.setPeerCli', { id: peer.id, enabled: true }))).toBe(true)
    await core.rpc('conversations.stop', { id: peer.id })
    await core.rpc('conversations.continue', { id: peer.id })
    expect(peerSpawn(peer.id)?.env?.CONCLAVE_CONVERSATION_ID).toBe(peer.id)
  })

  it('persists peer CLI settings and targets across restarts and applies them on launch', async () => {
    expect(await core.rpc('system.hello', { protocolVersion: PROTOCOL_VERSION }))
      .toMatchObject({ protocolVersion: PROTOCOL_VERSION, features: expect.arrayContaining(['line-bridge', 'line-bridge-options']) })
    const { conversation } = await core.rpc('lines.create', entry({ title: 'Peer CLI' }))
    expect(conversation.peerCliEnabled).toBeFalsy()
    expect(await core.rpc('conversations.setPeerCli', { id: conversation.id, enabled: true })).toMatchObject({ peerCliEnabled: true })
    const targets = [
      { nodeId: 'local', agent: 'codex' as const },
      { nodeId: 'gpu-1', agent: 'freehand' as const }
    ]
    expect(await core.rpc('conversations.setPeerCli', { id: conversation.id, enabled: true, targets }))
      .toMatchObject({ peerCliTargets: targets })
    expect(await core.rpc('conversations.setPeerCli', { id: conversation.id, enabled: true }))
      .toMatchObject({ peerCliTargets: targets })
    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({ peerCliEnabled: true, peerCliTargets: targets })
    const enabled = await launch(conversation.id)
    expect(enabled?.env).toMatchObject({
      CONCLAVE_HOME: home, CONCLAVE_CONVERSATION_ID: conversation.id, CONCLAVE_PEER_TARGETS: JSON.stringify(targets)
    })
    expect(enabled?.unsetEnv).toBeUndefined()
    expect(instructions(enabled?.args)).toContain('Allowed targets (nodeId:agent): local:codex, gpu-1:freehand. Do not invoke other targets.')
    expect(await core.rpc('conversations.setPeerCli', { id: conversation.id, enabled: true, targets: null }))
      .toMatchObject({ peerCliTargets: null })
    await core.rpc('conversations.stop', { id: conversation.id })
    await core.rpc('conversations.continue', { id: conversation.id })
    const unrestricted = peerSpawn(conversation.id)
    expect(unrestricted?.env?.CONCLAVE_PEER_TARGETS).toBeUndefined()
    expect(unrestricted?.unsetEnv).toEqual(['CONCLAVE_PEER_TARGETS'])
    // The restarted stage reads the new reach: no allowlist, so it is pointed at discovery.
    expect(instructions(unrestricted?.args)).toContain('Run conclave agents --all-nodes to inspect available local agents and online remote nodes.')

    const { conversation: disabledLine } = await core.rpc('lines.create', entry())
    await core.rpc('conversations.setPeerCli', { id: disabledLine.id, enabled: true })
    expect(await core.rpc('conversations.setPeerCli', { id: disabledLine.id, enabled: false })).toMatchObject({ peerCliEnabled: false })
    const disabled = await launch(disabledLine.id)
    expect(disabled).toBeDefined()
    expect(disabled?.env?.CONCLAVE_CONVERSATION_ID).toBeFalsy()
    expect(disabled?.env?.CONCLAVE_HOME).toBeFalsy()
    expect(disabled?.unsetEnv).toEqual(['CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID', 'CONCLAVE_BIN', 'CONCLAVE_PEER_TARGETS'])
    expect(launchArgs(disabled?.args)).toEqual(launchArgs(enabled?.args))
    expect(instructions(disabled?.args)).toBeNull()
    await core.close()
    core = openCore(home)
    expect(await core.rpc('conversations.get', { id: disabledLine.id })).toMatchObject({ peerCliEnabled: false })
    expect(await core.rpc('conversations.get', { id: conversation.id })).toMatchObject({ peerCliEnabled: true, peerCliTargets: null })
  })
})
