import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { CommandCheckProvider } from './command-check'
import { CheckRunner } from './check-runner'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { FlowService } from './flow-service'
import { FlowStore } from './flow-store'
import { HiddenTestProvider } from './hidden-test-provider'
import { OutboxStore } from './outbox-store'
import { OutboxWorker } from './outbox-worker'
import { ProjectRegistry } from './project-registry'
import { openSharedDatabase } from './sqlite-transaction'
import { TaskContractStore } from './task-contract-store'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { parseWireReplayFixture, wireReplayDaemon } from './wire-replay'

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'wire')
const tempDirs: string[] = []

function makeHarness(fixtureFile: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'conclave-wire-replay-'))
  tempDirs.push(root)
  const dbFile = path.join(root, 'conclave.db')
  const tasks = new TaskStore(dbFile)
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

  it('drives a full FlowService + TaskService + Outbox orchestrator run using replayed Antigravity ACP wire frames', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'conclave-wire-flow-'))
    tempDirs.push(root)
    const repo = path.join(root, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['-C', repo, 'init', '-b', 'main'], { encoding: 'utf8' })
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test User'], { encoding: 'utf8' })
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com'], { encoding: 'utf8' })
    writeFileSync(path.join(repo, 'README.md'), '# test\n')
    execFileSync('git', ['-C', repo, 'add', 'README.md'], { encoding: 'utf8' })
    execFileSync('git', ['-C', repo, 'commit', '-m', 'init'], { encoding: 'utf8' })

    const dbFile = path.join(root, 'conclave.db')
    const db = openSharedDatabase(dbFile)
    const taskStore = new TaskStore(db)
    const convStore = new ConversationStore(dbFile)
    const projects = new ProjectRegistry(dbFile)
    const flowStore = new FlowStore(db)
    const outboxStore = new OutboxStore(db)
    const outboxWorker = new OutboxWorker(outboxStore)
    const contracts = new TaskContractStore(dbFile)
    const attachmentsDir = path.join(root, 'attachments')
    mkdirSync(attachmentsDir, { recursive: true })
    const attachments = new AttachmentStore(attachmentsDir)
    const daemon = wireReplayDaemon([parseWireReplayFixture(path.join(FIXTURE_DIR, 'antigravity-acp-turn.jsonl'))])

    let flowService: FlowService | null = null
    const conversations = new ConversationService(
      convStore,
      daemon,
      path.join(root, 'sessions'),
      (event) => {
        if (event.type === 'chatItems') flowService?.observe(event.conversationId, event.items)
      },
      projects,
      attachments,
      (id) => ({ command: 'node', args: ['mcp', '--conversation', id] }),
      path.join(root, 'worktrees')
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') conversations.handleData(event)
      else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
      else conversations.handleStderr(event.sessionId, event.data)
    }

    const taskService = new TaskService(taskStore, projects, path.join(root, 'worktrees'), () => {}, attachments, conversations)
    taskService.setTaskContracts(contracts)
    const terminalStub = {
      run: async (conversationId: string, cwd: string, command: string) => ({
        id: randomUUID(),
        sessionId: 'term-1',
        cwd,
        title: 'check',
        createdAt: Date.now(),
        conversationId,
        command,
        exited: true,
        exitCode: 0
      }),
      waitForExit: async () => 0,
      read: async (_conversationId: string, id: string) => ({ id, command: 'true', output: 'check ok\n', truncated: false, running: false, exitCode: 0 }),
      kill: async () => {}
    }
    taskService.setCheckRunner(new CheckRunner(new CommandCheckProvider(terminalStub), { checkDetailed: async () => null }, new HiddenTestProvider(terminalStub)))

    flowService = new FlowService(flowStore, taskService, conversations, { changed: () => {} }, null, null, null, null, {
      store: outboxStore,
      worker: outboxWorker
    })

    const task = taskService.create({ title: 'Wire replay flow task', details: '', repos: [repo], agent: 'antigravity', dependsOn: [] })
    taskService.setContract(task.id, {
      goal: 'Pass check after replayed Antigravity turn',
      verification: {
        checks: [{ repo, command: 'node -e "process.exit(0)"', timeoutMs: 5000, required: true }],
        baseline: [],
        criteria: [],
        human: [],
        unknowns: []
      },
      constraints: { maxAttempts: 1, maxWallClockMs: 60_000 },
      risk: 'low',
      autonomy: 'auto'
    })

    const flow = await flowService.start(task.id, true, ['antigravity'])
    await outboxWorker.drain(`flow:${flow.id}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
    await outboxWorker.drain(`flow:${flow.id}`)

    const finished = flowService.get(flow.id)
    expect(finished.state).toBe('review')
    expect(taskService.get(task.id).status).toBe('review')
    expect(outboxStore.listEvents(`flow:${flow.id}`).some((ev) => ev.type === 'flow.started')).toBe(true)

    await outboxWorker.close()
    flowService.close()
    contracts.close()
    projects.close()
    convStore.close()
    taskStore.close()
    db.close()
  })
})
