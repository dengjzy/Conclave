import { syncLineIndex } from './line-index'
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as antigravityRuntime from './agents/antigravity/antigravity-runtime'
import * as piCli from './agents/pi/pi-cli'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { ProjectRegistry } from './project-registry'
import { CoreDatabase } from './core-database'
import { parseWireReplayFixture, wireReplayDaemon } from './wire-replay'

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wire')
const tempDirs: string[] = []

function makeHarness(fixtureFile: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'conclave-wire-replay-'))
  tempDirs.push(root)
  // The replay daemon owns process launch; only bypass the host's CLI discovery and version probes.
  vi.spyOn(antigravityRuntime, 'requireAntigravity').mockResolvedValue(path.join(root, 'agy'))
  vi.spyOn(piCli, 'requirePi').mockResolvedValue(path.join(root, 'pi'))
  const dbFile = path.join(root, 'conclave.db')
  const tasks = new CoreDatabase(dbFile)
  const convStore = new ConversationStore(dbFile)
  const projects = new ProjectRegistry(dbFile)
  const attachmentsDir = path.join(root, 'attachments')
  mkdirSync(attachmentsDir, { recursive: true })
  const daemon = wireReplayDaemon([parseWireReplayFixture(path.join(FIXTURE_DIR, fixtureFile))])
  const conversations = new ConversationService(
    convStore,
    daemon,
    path.join(root, 'sessions'),
    () => {},
    projects,
    new AttachmentStore(attachmentsDir),
    (id) => ({ command: 'node', args: ['mcp', '--conversation', id] }),
    path.join(root, 'worktrees')
  )
  daemon.deliver = (event) => {
    if (event.event === 'data') conversations.handleData(event)
    else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
    else conversations.handleStderr(event.sessionId, event.data)
  }
  return { root, tasks, convStore, projects, daemon, conversations }
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Provider Wire Replay', () => {
  it('replays a real recorded Antigravity ACP transcript through ConversationService and AcpDriver', async () => {
    const { root, tasks, convStore, projects, conversations } = makeHarness('antigravity-acp-turn.jsonl')
    const repo = path.join(root, 'workspace')
    mkdirSync(repo, { recursive: true })

    const created = await conversations.create('antigravity', [repo], false)
    await conversations.send(created.id, 'Reply with exactly AGY_WIRE_OK and nothing else.')
    await vi.waitFor(() => expect(conversations.messages(created.id).some(message => message.role === 'assistant' && message.complete)).toBe(true))
    expect(conversations.contextReceipt(created.id)?.items).toContainEqual({
      source: 'conclave-mcp', label: 'conclave', delivery: 'mcp', load: 'delivered', bytes: 0
    })

    const page = conversations.chatPage(created.id)
    const assistant = page.items.find((item) => item.kind === 'assistant')
    expect(assistant?.kind === 'assistant' ? assistant.text : '').toContain('AGY_WIRE_OK')
    const state = page.items.findLast((item) => item.kind === 'state')
    expect(state?.kind === 'state' ? state.models.some((m) => m.id === 'gemini-4-hydrogen') : false).toBe(true)
    const turn = page.items.find((item) => item.kind === 'turn')
    expect(turn?.kind === 'turn' ? turn.state : '').toBe('completed')

    const messages = conversations.messages(created.id)
    expect(messages.some((m) => m.role === 'assistant' && m.text.includes('AGY_WIRE_OK'))).toBe(true)

    projects.close()
    convStore.close()
    tasks.close()
  })

  it('replays a real recorded Pi RPC transcript including tool execution through ConversationService and PiDriver', async () => {
    const { root, tasks, convStore, projects, conversations } = makeHarness('pi-rpc-turn.jsonl')
    const repo = path.join(root, 'workspace')
    mkdirSync(repo, { recursive: true })

    const created = await conversations.create('pi', [repo], false)
    await conversations.send(created.id, 'Read hello.txt and reply with its exact contents plus PI_WIRE_OK.')
    await vi.waitFor(() => expect(conversations.messages(created.id).some(message => message.role === 'assistant' && message.complete)).toBe(true))

    const page = conversations.chatPage(created.id)
    const tool = page.items.find((item) => item.kind === 'tool')
    expect(tool?.kind === 'tool' ? tool.name : '').toBe('Read')
    const assistantText = page.items.filter((item) => item.kind === 'assistant').map((item) => item.text).join('\n')
    expect(assistantText).toContain('hello from fixture')
    expect(assistantText).toContain('PI_WIRE_OK')
    const state = page.items.findLast((item) => item.kind === 'state')
    expect(state?.kind === 'state' ? state.models.some((m) => m.id === 'deepseek/deepseek-flash') : false).toBe(true)

    const messages = conversations.messages(created.id)
    expect(messages.some((m) => m.role === 'assistant' && m.text.includes('PI_WIRE_OK'))).toBe(true)

    projects.close()
    convStore.close()
    tasks.close()
  })

  it('regenerates Line Markdown from recorded Pi messages after reopening SQLite', async () => {
    const { root, tasks, convStore, projects, conversations } = makeHarness('pi-rpc-turn.jsonl')
    const repo = path.join(root, 'workspace')
    mkdirSync(repo)
    try {
      const line = await conversations.create('pi', [repo], false)
      const ask = 'Read hello.txt and reply with its exact contents plus PI_WIRE_OK.'
      await conversations.send(line.id, ask)
      await vi.waitFor(() => expect(conversations.messages(line.id).some(m => m.role === 'assistant' && m.complete)).toBe(true))
      const reopened = new ConversationStore(path.join(root, 'conclave.db'))
      try {
        const persisted = reopened.get(line.id)
        expect(persisted?.agent).toBe('pi')
        const index = await syncLineIndex(persisted!, reopened.messages(line.id))
        expect(readFileSync(index.indexPath, 'utf8')).toContain(ask)
        expect(readFileSync(path.join(index.worksDir, 'work-1.md'), 'utf8')).toContain('PI_WIRE_OK')
      } finally { reopened.close() }
    } finally { projects.close(); convStore.close(); tasks.close() }
  })
})
