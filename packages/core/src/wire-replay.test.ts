import { MatterInput, WorkflowDefinition } from '@conclave/protocol'
import { WorkflowCatalog } from './workflow-catalog'
import { RunEngine } from './run-engine'
import { NodeMesh } from './node-mesh'
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
    await new Promise((resolve) => setTimeout(resolve, 40))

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
    await new Promise((resolve) => setTimeout(resolve, 60))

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

  it('attaches a recorded Pi turn to its matter and preserves the report after a restart', async () => {
    const { root, tasks, convStore, projects, conversations } = makeHarness('pi-rpc-turn.jsonl')
    try {
      const db = tasks.database()
      const catalog = new WorkflowCatalog(db)
      const matter = catalog.saveMatter(MatterInput.parse({ spaceId: 'default', title: 'Read file', stage: 'new' }))
      catalog.saveWorkflow(WorkflowDefinition.parse({ id: 'report', name: 'Report',
        steps: [{ key: 'read', kind: 'agent', title: 'Read', agent: { agent: 'pi' }, outputs: [{ name: 'answer', kind: 'report' }] }] }))
      const engine = new RunEngine(db, new NodeMesh(db, root), conversations, root)
      const run = engine.start({ spaceId: 'default', matterId: matter.id, workflowId: 'report', requestId: 'replay' })
      await vi.waitFor(async () => {
        await engine.tick()
        expect(catalog.runs({ spaceId: 'default', matterId: matter.id })[0]?.status).toBe('succeeded')
      }, { timeout: 5000 })
      const reopened = new CoreDatabase(path.join(root, 'conclave.db'))
      try {
        const history = new WorkflowCatalog(reopened.database())
        const [artifact] = history.artifacts({ spaceId: 'default', matterId: matter.id, runId: run.id })
        expect(artifact?.kind).toBe('report')
        expect(artifact?.stepRunId).toBe(history.steps(run.id)[0]?.id)
        expect(readFileSync(artifact!.uriOrPath, 'utf8')).toContain('PI_WIRE_OK')
      } finally { reopened.close() }
    } finally { projects.close(); convStore.close(); tasks.close() }
  })
})
