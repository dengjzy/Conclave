import { markHistoricallyRouted, retiredProviderReason } from '../test/historical-provider-rows'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type AgentKind, type AgentUsage, type ChatItem, type ScheduledRun, type UnattendedMode } from '@conclave/protocol'
import { CONTINUE_TEXT, SCHEDULED_GO_TEXT, UNATTENDED_NOTE } from './scheduled-prompt'
import { AttachmentStore } from './attachment-store'
import { pngBytes } from './image-fixtures'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { Rejection } from './rejection'
import { ScheduleService } from './schedule-service'
import { UsageLimitResumes } from './usage-limit-resume'
import { MIGRATIONS, CoreDatabase } from './core-database'
import { applyLegacyMigrations } from './legacy-database'
import { HistoricalWorkbenchRows } from '../test/historical-workbench-rows'

const HOUR = 3_600_000

describe('ScheduleService', () => {
  let root: string
  let database: string
  let core: CoreDatabase
  let store: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let conversations: ConversationService
  let schedules: ScheduleService
  let clock: number
  let usage: AgentUsage[]
  let mode: UnattendedMode
  let announced: ScheduledRun[]
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  let limits: UsageLimitResumes
  let emitted: ChatItem[]
  let beforeQuotaWait: ((agent: AgentKind) => Promise<void>) | undefined

  function serve(): void {
    conversations = new ConversationService(store, daemon, path.join(root, 'sessions'),
      (event) => { if (event.type === 'chatItems') limits.observe(event.conversationId, event.items) },
      projects, attachments())
    const target = conversations
    daemon.deliver = (event) => {
      if (event.event === 'data') target.handleData(event)
      else if (event.event === 'exit') target.handleExit(event.sessionId, event.exitCode)
      else target.handleStderr(event.sessionId, event.data)
    }
    schedules = new ScheduleService(database, {
      beforeQuotaWait: (agent) => beforeQuotaWait?.(agent) ?? Promise.resolve(),
      conversations,
      usage: { list: () => usage, refresh: async () => usage },
      mode: () => mode,
      emit: (runs) => { announced = runs },
      limitChanged: (conversationId, limit) => limits.announce(conversationId, limit),
    }, () => clock)
    limits = new UsageLimitResumes(schedules, conversations, { list: () => usage }, (_conversationId, items) => emitted.push(...items), () => clock)
  }

  // The first `turns` messages Claude Code gets run into the five-hour limit; later ones go through.
  function limitTurns(turns: number, resetsAt: number | null): void {
    const answer = daemon.reply
    let left = turns
    daemon.reply = (sessionId, text) => {
      if (left <= 0) return answer(sessionId, text)
      left -= 1
      if (resetsAt !== null) daemon.emit(sessionId, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: resetsAt / 1000 } })
      daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit", duration_ms: 20 })
    }
  }

  async function limitedChat(resetsAt: number | null = clock + HOUR) {
    limitTurns(1, resetsAt)
    const conversation = await conversations.create('claude', [])
    await conversations.send(conversation.id, 'refactor the payments module')
    await settle()
    const item = conversations.chatPage(conversation.id).items.find((each) => each.kind === 'usageLimit')
    if (!item) throw new Error('no usage limit item')
    return { id: conversation.id, item }
  }

  const statusOf = (item: ChatItem) => {
    const [decorated] = limits.decorate([item])
    return decorated?.kind === 'usageLimit' ? decorated : null
  }
  const continues = (id: string) => userTexts(id).filter((text) => text === CONTINUE_TEXT)
  const modeSwitches = (id: string) => daemon.written(conversations.get(id).sessionId ?? '').filter((frame) => JSON.stringify(frame).includes('set_permission_mode'))

  function attachments(): AttachmentStore {
    const dir = path.join(root, 'attachments')
    mkdirSync(dir, { recursive: true })
    return new AttachmentStore(dir)
  }

  function exhausted(resetsAt: number | null): AgentUsage[] {
    return [{ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt }] }]
  }

  // Ticks, then lets the started agent answer.
  async function due(): Promise<void> {
    await schedules.tick()
    await settle()
  }

  const userTexts = (id: string) => conversations.chatPage(id).items.flatMap((item) => (item.kind === 'user' ? [item.text] : []))
  const run = (id: string) => schedules.list().find((each) => each.id === id)

  beforeEach(() => {
    beforeQuotaWait = undefined
    root = mkdtempSync(path.join(os.tmpdir(), 'conclave-schedule-'))
    database = path.join(root, 'conclave.db')
    core = new CoreDatabase(database)
    store = new ConversationStore(database)
    projects = new ProjectRegistry(database)
    daemon = fakeChatDaemon()
    clock = Date.now()
    usage = []
    mode = 'acceptEdits'
    announced = []
    emitted = []
    serve()
  })

  afterEach(async () => {
    await schedules.stop()
    projects.close()
    store.close()
    core.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects Cursor scheduling and rechecks a target whose agent changed before dispatch', async () => {
    const chat = await conversations.create('cursor', [], undefined, { deferStart: true })
    const target = { kind: 'conversation', conversationId: chat.id, text: 'Later' } as const
    expect(() => schedules.create(target, null)).toThrow(expect.objectContaining({ reason: 'agent-unattended-unsupported' }))
    const original = await conversations.create('claude', [])
    const row = schedules.create({ ...target, conversationId: original.id }, clock + HOUR)
    core.database().prepare("UPDATE conversations SET agent = 'cursor' WHERE id = ?").run(original.id)
    clock += HOUR
    await due()
    expect(run(row.id)).toMatchObject({ status: 'failed', error: 'agent-unattended-unsupported' })
    expect(userTexts(original.id)).toEqual([])
  })

  it('fails a scheduled send to historical routing rather than waiting on native quota', async () => {
    usage = exhausted(clock + 2 * HOUR)
    const conversation = await conversations.create('claude', [], undefined, { deferStart: true })
    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: 'Implement the plan' }, clock)
    markHistoricallyRouted(core.database(), conversation.id)
    await due()
    expect(run(scheduled.id)).toMatchObject({ status: 'failed', error: retiredProviderReason })
    expect(userTexts(conversation.id)).toEqual([])
  })

  it('sends a conversation\'s message once its time has come and the quota has reset, unattended', async () => {
    const conversation = await conversations.create('claude', [])
    const resetsAt = clock + 2 * HOUR
    usage = exhausted(resetsAt)
    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: 'Implement the plan' }, clock + HOUR)
    expect(scheduled).toMatchObject({ status: 'waiting', title: '新会话', agent: 'claude', notBefore: clock + HOUR })
    expect(announced.map((each) => each.id)).toEqual([scheduled.id])

    await due()
    expect(run(scheduled.id)).toMatchObject({ status: 'waiting', resetsAt: null })
    clock += HOUR
    await due()
    expect(run(scheduled.id)).toMatchObject({ status: 'waiting', resetsAt })
    expect(userTexts(conversation.id)).toEqual([])

    usage = []
    clock = resetsAt + 5_000
    await due()
    expect(run(scheduled.id)).toMatchObject({ status: 'started', conversationId: conversation.id, settledAt: clock })
    expect(userTexts(conversation.id)).toEqual([`${UNATTENDED_NOTE}\n\nImplement the plan`])
    expect(daemon.written(conversations.get(conversation.id).sessionId ?? '')).toEqual(expect.arrayContaining([
      expect.objectContaining({ request: { subtype: 'set_permission_mode', mode: 'acceptEdits' } })
    ]))

    await due()
    expect(userTexts(conversation.id)).toHaveLength(1)
  })

  it('sends the pictures a message was scheduled with, and pictures alone as they are', async () => {
    const image = (await new AttachmentStore(path.join(root, 'attachments')).put(pngBytes(4, 3))).id
    const conversation = await conversations.create('claude', [])
    schedules.create({ kind: 'conversation', conversationId: conversation.id, text: 'What is wrong here?', images: [image] }, null)
    await due()
    const pictures = () => conversations.chatPage(conversation.id).items.flatMap((item) => (item.kind === 'user' ? [item.images.map((each) => each.id)] : []))
    expect(userTexts(conversation.id)).toEqual([`${UNATTENDED_NOTE}\n\nWhat is wrong here?`])
    expect(pictures()).toEqual([[image]])

    const alone = await conversations.create('claude', [])
    schedules.create({ kind: 'conversation', conversationId: alone.id, text: '', images: [image] }, null)
    await due()
    // Not the go-ahead to carry out a plan: the pictures are the message.
    expect(userTexts(alone.id)).toEqual([UNATTENDED_NOTE])
  })

  it('starts a released agent again in the unattended mode, and goes on with its plan when told nothing more', async () => {
    const conversation = await conversations.create('claude', [])
    await conversations.stop(conversation.id)
    mode = 'bypass'
    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: '' }, null)
    await due()
    expect(run(scheduled.id)?.status).toBe('started')
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions']))
    expect(userTexts(conversation.id)).toEqual([`${UNATTENDED_NOTE}\n\n${SCHEDULED_GO_TEXT}`])
  })

  it('approves a plan the agent waits on, rather than sending into its turn', async () => {
    const conversation = await conversations.create('claude', [])
    const sessionId = conversations.get(conversation.id).sessionId ?? ''
    daemon.reply = (id) => daemon.emit(id, {
      type: 'control_request', request_id: 'plan-1',
      request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# Plan' }, tool_use_id: 'toolu_plan-1' }
    })
    await conversations.send(conversation.id, 'Plan the refactor')
    await settle()
    expect(conversations.get(conversation.id).chat?.turn).toBe('awaiting')

    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: '' }, null)
    await due()
    expect(run(scheduled.id)?.status).toBe('started')
    expect(daemon.written(sessionId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'control_response', response: expect.objectContaining({ request_id: 'plan-1' }) })
    ]))
    expect(userTexts(conversation.id)).toEqual(['Plan the refactor'])
  })

  it('goes one run per agent at a time, in the order the user put them', async () => {
    const first = await conversations.create('claude', [])
    const second = await conversations.create('claude', [])
    // The first run's turn keeps going until the test ends it.
    const answer = daemon.reply
    daemon.reply = () => {}
    const a = schedules.create({ kind: 'conversation', conversationId: first.id, text: 'first' }, clock + HOUR)
    const b = schedules.create({ kind: 'conversation', conversationId: second.id, text: 'second' }, clock + HOUR)
    schedules.reorder([b.id, a.id])
    expect(schedules.list().map((each) => each.id)).toEqual([b.id, a.id])

    clock += HOUR
    await due()
    expect(run(b.id)?.status).toBe('started')
    expect(run(a.id)?.status).toBe('waiting')
    await due()
    expect(run(a.id)).toMatchObject({ status: 'waiting', heldBy: run(b.id)?.title })

    daemon.reply = answer
    const sessionId = conversations.get(second.id).sessionId ?? ''
    daemon.emit(sessionId, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed', duration_ms: 5 })
    await due()
    expect(run(a.id)?.status).toBe('started')
  })

  it('lets the next run go once the user carries the running one\'s conversation on themselves', async () => {
    const first = await conversations.create('claude', [])
    const second = await conversations.create('claude', [])
    daemon.reply = () => {}
    const a = schedules.create({ kind: 'conversation', conversationId: first.id, text: 'first' }, clock + HOUR)
    const b = schedules.create({ kind: 'conversation', conversationId: second.id, text: 'second' }, clock + HOUR)
    clock += HOUR
    await due()
    await due()
    expect(run(b.id)?.status).toBe('waiting')

    clock += 1
    schedules.userActed(first.id, clock)
    await due()
    expect(run(b.id)).toMatchObject({ status: 'started', heldBy: null })
  })

  it('starts runs of an agent side by side while its quota has room, but not just after it came back', async () => {
    const quota = (usedPercent: number): AgentUsage[] => [{ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: clock, resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: clock + 4 * HOUR }] }]
    const chats = await Promise.all([1, 2, 3].map(() => conversations.create('claude', [])))
    daemon.reply = () => {}
    usage = exhausted(clock + HOUR)
    const [a, b, c] = chats.map((chat, index) => schedules.create({ kind: 'conversation', conversationId: chat.id, text: `run ${index}` }, null))
    await due()
    expect(run(a!.id)?.status).toBe('waiting')

    clock += HOUR + 10_000
    usage = quota(10)
    await due()
    await due()
    expect([run(a!.id)?.status, run(b!.id)?.status]).toEqual(['started', 'waiting'])

    clock += 30 * 60_000
    usage = quota(70)
    await due()
    expect(run(b!.id)?.status).toBe('waiting')
    usage = quota(20)
    await due()
    expect([run(b!.id)?.status, run(c!.id)?.status]).toEqual(['started', 'waiting'])
    await due()
    expect(run(c!.id)?.status).toBe('started')
  })

  it('tries again after a transient scheduled turn and gives up on a permanent refusal', async () => {
    const { id } = await conversations.create('claude', [])
    const queued = schedules.create({ kind: 'conversation', conversationId: id, text: 'retry' }, clock + HOUR)
    const send = conversations.runScheduled.bind(conversations)
    conversations.runScheduled = async () => { throw new Error('agent disconnected') }
    clock += HOUR
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'waiting', attempts: 1, error: 'agent disconnected' })
    await due()
    expect(run(queued.id)?.attempts).toBe(1)
    conversations.runScheduled = async () => { throw new Rejection('stage-read-only') }
    clock += 60_000
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'failed', attempts: 2, error: 'stage-read-only' })
    expect(userTexts(id)).toEqual([])
    conversations.runScheduled = send
    schedules.clear()
    expect(schedules.list()).toEqual([])
  })

  it('keeps a capacity-blocked conversation queued without using retry attempts', async () => {
    const live = await conversations.create('claude', [])
    conversations.setCapacity({ maxConcurrentAgents: 1, agentConcurrency: { claude: 1 } }, () => { void schedules.tick() })
    const deferred = await conversations.create('claude', [], undefined, { deferStart: true })
    const queued = schedules.create({ kind: 'conversation', conversationId: deferred.id, text: 'go' }, null)
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'waiting', attempts: 0 })
    expect(userTexts(deferred.id)).toEqual([])
    daemon.exit(live.sessionId!, 0)
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'started', attempts: 0 })
    expect(userTexts(deferred.id)).toHaveLength(1)
  })

  it('waits for a slot when admission changes between the quota check and launch', async () => {
    const { id } = await conversations.create('claude', [])
    const send = conversations.runScheduled.bind(conversations)
    conversations.runScheduled = async () => { throw new Rejection('agent-capacity') }
    const queued = schedules.create({ kind: 'conversation', conversationId: id, text: 'go' }, null)
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'waiting', attempts: 0, error: 'agent-capacity' })
    expect(userTexts(id)).toEqual([])
    conversations.runScheduled = send
    clock += 60_000
    await due()
    expect(run(queued.id)).toMatchObject({ status: 'started', attempts: 0, error: null })
    expect(userTexts(id)).toHaveLength(1)
  })

  it('takes a start core was making when it stopped as made, once its message went out', async () => {
    const conversation = await conversations.create('claude', [])
    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: 'go' }, clock + HOUR)
    await conversations.send(conversation.id, 'go', [], false, false, `schedule:${scheduled.id}`)
    await settle()
    const raw = new DatabaseSync(database)
    raw.prepare("UPDATE scheduled_runs SET status = 'starting' WHERE id = ?").run(scheduled.id)
    raw.close()
    await schedules.stop()
    serve()
    schedules.start()
    expect(run(scheduled.id)).toMatchObject({ status: 'started', conversationId: conversation.id })
    expect(schedules.openCount()).toBe(0)
  })

  it('lets the user edit, cancel and run a waiting run, and not one that is settled', async () => {
    const conversation = await conversations.create('claude', [])
    const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: 'first draft' }, clock + HOUR)
    expect(schedules.update(scheduled.id, { text: 'second draft', notBefore: clock + 2 * HOUR }))
      .toMatchObject({ target: { text: 'second draft' }, notBefore: clock + 2 * HOUR })
    expect(schedules.openCount()).toBe(1)
    expect(schedules.cancel(scheduled.id)).toMatchObject({ status: 'cancelled' })
    expect(() => schedules.cancel(scheduled.id)).toThrow(expect.objectContaining({ reason: 'schedule-settled' }))
    await expect(schedules.runNow(scheduled.id)).rejects.toMatchObject({ reason: 'schedule-settled' })
    expect(schedules.openCount()).toBe(0)
  })

  describe('resuming after a usage limit', () => {
    it('checks automatic resets before the natural reset deadline and resumes immediately once quota is restored', async () => {
      const resetsAt = clock + HOUR
      usage = exhausted(resetsAt)
      const { id } = await limitedChat(resetsAt)
      const checked: AgentKind[] = []
      beforeQuotaWait = async (agent) => { checked.push(agent); usage = []; schedules.quotaRestored(agent) }
      await due()
      expect(checked).toEqual(['claude'])
      expect(continues(id)).toHaveLength(1)
      expect(schedules.list()[0]).toMatchObject({ status: 'started', notBefore: null })
    })

    it('preserves a user-edited future deadline when quota is restored', async () => {
      const resetsAt = clock + HOUR
      const { id } = await limitedChat(resetsAt)
      const waiting = schedules.list()[0]
      if (!waiting) throw new Error('missing scheduled resume')
      schedules.update(waiting.id, { notBefore: clock + 2 * HOUR })
      schedules.quotaRestored('claude')
      await due()
      expect(continues(id)).toHaveLength(0)
      expect(run(waiting.id)?.notBefore).toBe(clock + 2 * HOUR)
    })

    it('schedules a resume ahead of the queue, and resumes once the limit lifts, keeping the mode', async () => {
      const resetsAt = clock + HOUR
      const { id, item } = await limitedChat(resetsAt)
      const [run] = schedules.list()
      expect(run).toMatchObject({ target: { kind: 'resume', conversationId: id, stageId: item.stageId, itemId: item.id }, status: 'waiting', notBefore: resetsAt + 5_000 })
      expect(statusOf(item)).toMatchObject({ status: 'waiting', autoContinue: true, resetsAt, continueAt: resetsAt + 5_000, runId: run?.id })

      await due()
      expect(continues(id)).toHaveLength(0)
      clock = resetsAt + 5_000
      await due()
      expect(continues(id)).toHaveLength(1)
      expect(modeSwitches(id)).toEqual([])
      expect(userTexts(id).at(-1)).not.toContain(UNATTENDED_NOTE)
      expect(statusOf(item)).toMatchObject({ status: 'continued', continuedAt: clock, continueAt: null })
      expect(emitted.at(-1)).toMatchObject({ kind: 'usageLimit', status: 'continued' })

      clock += HOUR
      await due()
      expect(continues(id)).toHaveLength(1)
    })

    it('moves to another account with quota and goes on at once there, resuming the same session', async () => {
      let active = 'default'
      conversations.setAccounts({
        activeOf: () => active,
        launch: async () => ({ id: active, env: active === 'default' ? null : { CLAUDE_CONFIG_DIR: `/accounts/${active}` } })
      })
      limits = new UsageLimitResumes(schedules, conversations, { list: () => usage }, (_conversationId, items) => emitted.push(...items), () => clock,
        (_agent, spent) => (spent === active ? (active = 'work') : active))
      const { id, item } = await limitedChat(clock + HOUR)
      const session = conversations.stages(id).at(-1)?.providerSessionId
      expect(schedules.list()[0]).toMatchObject({ target: { kind: 'resume', switchedTo: 'work' }, notBefore: null })
      expect(statusOf(item)).toMatchObject({ switchedTo: 'work' })
      await due()
      expect(continues(id)).toHaveLength(1)
      const stage = conversations.stages(id).at(-1)
      expect(stage).toMatchObject({ account: 'work', providerSessionId: session })
      expect(daemon.spawns.at(-1)?.env).toMatchObject({ CLAUDE_CONFIG_DIR: '/accounts/work' })
      expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume', session]))
      expect(statusOf(item)?.status).toBe('continued')
    })

    it('waits for the reset as before when no other account has quota', async () => {
      conversations.setAccounts({ activeOf: () => 'default', launch: async () => ({ id: 'default', env: null }) })
      limits = new UsageLimitResumes(schedules, conversations, { list: () => usage }, (_conversationId, items) => emitted.push(...items), () => clock, () => null)
      const resetsAt = clock + HOUR
      await limitedChat(resetsAt)
      expect(schedules.list()[0]).toMatchObject({ target: { kind: 'resume' }, notBefore: resetsAt + 5_000 })
      expect(schedules.list()[0]?.target).not.toHaveProperty('switchedTo')
    })

    it('goes on in a new stage when the agent was released meanwhile, resuming its session', async () => {
      const { id, item } = await limitedChat()
      await conversations.releaseIdle(Date.now() + 31 * 60_000)
      expect(conversations.get(id).sessionId).toBeNull()
      clock += 2 * HOUR
      await due()
      expect(conversations.get(id).sessionId).not.toBeNull()
      expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--resume']))
      expect(continues(id)).toHaveLength(1)
      expect(statusOf(item)?.status).toBe('continued')
    })

    it('waits on when the fresh reading says the limit has not lifted, and learns the reset from it when the agent did not say', async () => {
      const { id, item } = await limitedChat()
      const later = clock + 3 * HOUR
      usage = exhausted(later)
      clock += 2 * HOUR
      await due()
      expect(continues(id)).toHaveLength(0)
      expect(statusOf(item)).toMatchObject({ status: 'waiting', resetsAt: later, continueAt: later + 5_000 })

      clock = Date.now()
      usage = exhausted(clock + HOUR)
      const second = await limitedChat(null)
      expect(statusOf(second.item)).toMatchObject({ resetsAt: clock + HOUR, continueAt: clock + HOUR + 5_000 })
    })

    it('stays put once the user goes on another way, or turns it off; checking again makes a new resume', async () => {
      const first = await limitedChat()
      // A limit the user's own message ran into, while it was being sent, stays.
      limits.cancelFor(first.id, clock - 1)
      expect(statusOf(first.item)?.status).toBe('waiting')
      limits.cancelFor(first.id, clock + 1)
      clock += 2 * HOUR
      await due()
      expect(continues(first.id)).toHaveLength(0)
      expect(statusOf(first.item)).toMatchObject({ status: 'cancelled', autoContinue: false })
      limits.setAutoContinue(first.id, first.item.stageId, first.item.id, true)
      expect(statusOf(first.item)).toMatchObject({ status: 'waiting', autoContinue: true })
      await due()
      expect(continues(first.id)).toHaveLength(1)

      clock = Date.now()
      const second = await limitedChat(clock + HOUR)
      limits.setAutoContinue(second.id, second.item.stageId, second.item.id, false)
      clock += 2 * HOUR
      await due()
      expect(continues(second.id)).toHaveLength(0)
      // Unchecked, the card stays for the user to check again or retry.
      expect(statusOf(second.item)).toMatchObject({ status: 'waiting', autoContinue: false, continueAt: null })
      expect(schedules.openCount()).toBe(0)
    })

    it('lets one retry through at a time, and continues at once without waiting for the reset', async () => {
      const { id, item } = await limitedChat()
      const [first, second] = await Promise.allSettled([
        limits.retry(id, item.stageId, item.id),
        limits.retry(id, item.stageId, item.id)
      ])
      expect(first.status).toBe('fulfilled')
      expect(second).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ reason: 'usage-limit-busy' }) })
      await settle()
      expect(continues(id)).toHaveLength(1)
      await expect(limits.retry(id, item.stageId, item.id)).rejects.toMatchObject({ reason: 'usage-limit-settled' })
    })

    it('does not send again for a try that went out before core stopped, under either name', async () => {
      const { id, item } = await limitedChat()
      const [run] = schedules.list()
      await conversations.send(id, CONTINUE_TEXT, [], false, false, `usage-limit:${run?.id}`)
      await settle()
      const raw = new DatabaseSync(database)
      raw.prepare("UPDATE scheduled_runs SET status = 'starting'").run()
      raw.close()
      await schedules.stop()
      serve()
      schedules.start()
      expect(statusOf(item)?.status).toBe('continued')
      expect(continues(id)).toHaveLength(1)
    })

    it('upgrades a v71 copy with two task chats, reviewed text and both quota resume targets', async () => {
      const first = await limitedChat(clock + HOUR)
      const second = await limitedChat(clock + HOUR)
      const converted = schedules.create({ kind: 'conversation', conversationId: second.id, text: 'finish the report' }, clock + HOUR)
      expect(converted.target).toMatchObject({ kind: 'conversation', resumes: { stageId: second.item.stageId, itemId: second.item.id } })
      const resume = schedules.list().find(row => row.target.kind === 'resume')!
      await conversations.send(second.id, 'finish the report', [], false, false, `schedule:${converted.id}`)
      await settle()
      await schedules.stop()
      store.close()
      projects.close()
      const legacy = new DatabaseSync(path.join(root, 'legacy.db'))
      applyLegacyMigrations(legacy, MIGRATIONS.slice(0, 71))
      legacy.prepare('ATTACH DATABASE ? AS source').run(database)
      for (const table of ['conversations', 'conversation_stages', 'conversation_messages', 'scheduled_runs']) {
        const columns = legacy.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => String(name)).join(', ')
        legacy.exec(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM source.${table}`)
      }
      legacy.exec('DETACH DATABASE source')
      expect(legacy.prepare('PRAGMA user_version').get()?.user_version).toBe(71)
      legacy.prepare("UPDATE scheduled_runs SET status='starting' WHERE id=?").run(converted.id)
      const taskId = 'c4fe4652-67c9-460f-9921-90cd2cc46cee'
      legacy.prepare("INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES (?,'Meeting','done',1,3)").run(taskId)
      legacy.prepare("UPDATE conversations SET task_id=? WHERE id IN (?,?)").run(taskId, first.id, second.id)
      const segments = [{ startMs: 0, endMs: 30, text: 'Reviewed transcript.' }]
      legacy.prepare(`INSERT INTO capability_runs(id,task_id,request_id,action_id,node_id,node_label,audio_hash,status,segments,created_at,reviewed_at)
        VALUES ('49e6ef55-19d3-48c4-b3d9-e85209b56c45',?,'migration','transcribe','local','Local','hash','succeeded',?,2,3)`)
        .run(taskId, JSON.stringify(segments))
      database = path.join(root, 'upgrade-copy.db')
      legacy.prepare('VACUUM INTO ?').run(database)
      legacy.close()

      core.close()
      core = new CoreDatabase(database)
      const rows = () => {
        const catalog = new HistoricalWorkbenchRows(core.database())
        const matter = catalog.matter(taskId)
        return { matter, runs: catalog.runs({ spaceId: matter.spaceId, matterId: matter.id }).map(workRun => ({
          workRun, steps: catalog.steps(workRun.id).map(step => ({ step, artifacts: catalog.artifacts({ spaceId: matter.spaceId, stepRunId: step.id }) }))
        })) }
      }
      const imported = rows()
      expect(imported.runs).toHaveLength(3)
      const steps = imported.runs.flatMap(r => r.steps)
      expect(steps.flatMap(({ step }) => step.conversationId ? [step.conversationId] : []).sort()).toEqual([first.id, second.id].sort())
      expect(steps.flatMap(s => s.artifacts).find(a => a.kind === 'transcript')?.metadata.segments).toEqual(segments)
      expect(core.database().prepare('PRAGMA user_version').get()?.user_version).toBe(83)
      core.close()
      core = new CoreDatabase(database)
      expect(rows()).toEqual(imported)
      expect(core.database().prepare('PRAGMA foreign_key_check').all()).toEqual([])

      store = new ConversationStore(database)
      projects = new ProjectRegistry(database)
      serve()
      await conversations.reconcile((await daemon.request('list', {})).sessions)
      schedules.start()
      await due()
      expect(userTexts(second.id).filter(text => text === 'finish the report')).toHaveLength(1)
      expect(run(converted.id)?.status).toBe('started')
      expect(run(resume.id)?.status).toBe('waiting')
      clock += 2 * HOUR
      await due()
      await due()
      expect(run(resume.id)).toMatchObject({ status: 'started', error: null })
      expect(continues(first.id)).toHaveLength(1)
      expect(userTexts(second.id).filter(text => text === 'finish the report')).toHaveLength(1)
    })

    it('only shows a limit a replayed log brings back from before it was seen', async () => {
      const { id, item } = await limitedChat()
      const old = { ...item, id: 'limit:old', at: clock - HOUR }
      limits.observe(id, [old])
      expect(schedules.openCount()).toBe(1)
      expect(statusOf(old)).toMatchObject({ status: 'cancelled', autoContinue: false, runId: null })
      expect(statusOf({ ...item, id: 'limit:unknown' })).toMatchObject({ status: 'cancelled', autoContinue: false, continueAt: null })
    })

    it('drops a resume when its conversation is deleted or handed to another agent', async () => {
      const first = await limitedChat()
      schedules.conversationDeleted(first.id)
      expect(statusOf(first.item)?.status).toBe('cancelled')
      clock = Date.now()
      const second = await limitedChat()
      schedules.conversationChanged({ id: second.id, agent: 'codex' })
      expect(statusOf(second.item)?.status).toBe('cancelled')
      expect(schedules.openCount()).toBe(0)
    })

    it('lets a run the user scheduled take a limit over, continuing the stopped turn in its words', async () => {
      limitTurns(1, clock + HOUR)
      const conversation = await conversations.create('claude', [])
      const scheduled = schedules.create({ kind: 'conversation', conversationId: conversation.id, text: '' }, clock + 2 * HOUR)
      await conversations.send(conversation.id, 'refactor the payments module')
      await settle()
      const item = conversations.chatPage(conversation.id).items.find((each) => each.kind === 'usageLimit')
      expect(schedules.list().filter((run) => run.status === 'waiting')).toHaveLength(1)
      expect(run(scheduled.id)?.target).toMatchObject({ kind: 'conversation', resumes: { stageId: item?.stageId, itemId: item?.id } })
      expect(item && statusOf(item)).toMatchObject({ status: 'waiting', autoContinue: true, continueAt: clock + 2 * HOUR, runId: scheduled.id })

      clock += 2 * HOUR
      await due()
      expect(userTexts(conversation.id)).toEqual(['refactor the payments module', `${UNATTENDED_NOTE}\n\n${CONTINUE_TEXT}`])
      expect(item && statusOf(item)?.status).toBe('continued')
    })

    it('turns a waiting resume into the run the user schedules on that chat, under the same id', async () => {
      const { id, item } = await limitedChat()
      const [resume] = schedules.list()
      const converted = schedules.create({ kind: 'conversation', conversationId: id, text: 'and then run the tests' }, null)
      expect(converted.id).toBe(resume?.id)
      expect(converted.target).toMatchObject({ kind: 'conversation', text: 'and then run the tests', resumes: { stageId: item.stageId, itemId: item.id } })
      expect(schedules.list()).toHaveLength(1)

      await due()
      expect(userTexts(id)).toEqual(['refactor the payments module', `${UNATTENDED_NOTE}\n\nand then run the tests`])
      expect(statusOf(item)?.status).toBe('continued')
    })

    it('resumes before a run the user scheduled that is due at the same time', async () => {
      const other = await conversations.create('claude', [])
      usage = exhausted(clock + HOUR)
      const user = schedules.create({ kind: 'conversation', conversationId: other.id, text: 'nightly' }, null)
      await due()
      const { id } = await limitedChat(clock + HOUR)
      expect(schedules.list().map((each) => each.target.kind)).toEqual(['resume', 'conversation'])

      usage = []
      clock += HOUR + 5_000
      await due()
      expect(continues(id)).toHaveLength(1)
      expect(run(user.id)?.status).toBe('waiting')
    })

    it('waits a while before resuming again when the resume itself ran into the limit', async () => {
      // Items carry the real time, so the reset stays within a few minutes of it.
      const MINUTE = 60_000
      limitTurns(2, null)
      usage = exhausted(clock + MINUTE)
      const conversation = await conversations.create('claude', [])
      await conversations.send(conversation.id, 'go')
      await settle()
      expect(schedules.list()[0]?.notBefore).toBe(clock + MINUTE + 5_000)

      usage = []
      clock += MINUTE + 5_000
      await due()
      expect(continues(conversation.id)).toHaveLength(1)
      const again = schedules.list().find((each) => each.status === 'waiting')
      expect(again?.notBefore).toBe(clock + 15 * 60_000)
      await due()
      expect(continues(conversation.id)).toHaveLength(1)
    })
  })

  function legacyRun(kind: 'task' | 'routine', notBefore: number | null = null, status = 'waiting') {
    const id = randomUUID()
    const routineId = kind === 'routine' ? randomUUID() : null
    const target = kind === 'routine' ? { kind, routineId } : { kind, taskId: randomUUID(), afterDependencies: true }
    core.database().prepare(`INSERT INTO scheduled_runs
      (id, target, agent, title, not_before, position, status, routine_id, created_at, updated_at)
      VALUES (?, ?, 'claude', ?, ?, 1, ?, ?, ?, ?)`)
      .run(id, JSON.stringify(target), kind, notBefore, status, routineId, clock, clock)
    return id
  }

  const saved = (id: string) => core.database().prepare('SELECT * FROM scheduled_runs WHERE id=?').get(id)
  const queue = async (text: string, notBefore: number | null = clock + HOUR) => {
    const chat = await conversations.create('claude', [])
    const row = schedules.create({ kind: 'conversation', conversationId: chat.id, text }, notBefore)
    return { chat, row }
  }

  it('settles a retired task without reading its archive or spending quota', async () => {
    const id = legacyRun('task')
    usage = exhausted(null)
    expect(schedules.openCount()).toBe(1)
    await due()
    expect(saved(id)).toMatchObject({ status: 'cancelled', error: 'task-retired', settled_at: clock, attempts: 0 })
    expect(run(id)?.target).toMatchObject({ kind: 'task', afterDependencies: true })
    expect(schedules.openCount()).toBe(0)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('keeps the original routine occurrence as archived schedule history', async () => {
    const id = legacyRun('routine')
    const original = saved(id)
    expect(run(id)?.status).toBe('waiting')
    await due()
    expect(saved(id)).toMatchObject({ routine_id: original?.routine_id, target: original?.target, error: 'routine-retired', status: 'cancelled' })
    expect(schedules.list()).toEqual([])
    schedules.clear()
    expect(saved(id)?.settled_at).toBe(clock)
    expect(store.list()).toEqual([])
  })

  it('respects a future historic deadline until it comes due', async () => {
    const id = legacyRun('task', clock + HOUR)
    await due()
    expect(run(id)).toMatchObject({ status: 'waiting', attempts: 0, error: null })
    clock += HOUR - 1
    await due()
    expect(schedules.openCount()).toBe(1)
    clock += 1
    await due()
    expect(saved(id)?.status).toBe('cancelled')
    expect(saved(id)?.error).toBe('task-retired')
    expect(schedules.openCount()).toBe(0)
  })

  it('resolves a manual start of a retired target without starting a process', async () => {
    const id = legacyRun('routine', clock + HOUR)
    expect(schedules.list().map(r => r.id)).toEqual([id])
    expect(await schedules.runNow(id)).toMatchObject({ status: 'cancelled', error: 'routine-retired' })
    await expect(schedules.runNow(id)).rejects.toMatchObject({ reason: 'schedule-settled' })
    expect(saved(id)?.attempts).toBe(0)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('recovers a claimed task across process restart and retires it once', async () => {
    const id = legacyRun('task', null, 'starting')
    await schedules.stop()
    serve()
    schedules.start()
    await due()
    expect(saved(id)).toMatchObject({ error: 'task-retired', attempts: 0, status: 'cancelled', settled_at: clock })
    clock += HOUR
    await due()
    expect(saved(id)?.settled_at).toBe(clock - HOUR)
    expect(schedules.openCount()).toBe(0)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('lets a conversation dispatch alongside due retired rows', async () => {
    const task = legacyRun('task')
    const routine = legacyRun('routine')
    const { chat, row } = await queue('run beside history', null)
    await due()
    expect(saved(task)?.error).toBe('task-retired')
    expect(saved(routine)?.error).toBe('routine-retired')
    expect(run(row.id)).toMatchObject({ status: 'started', conversationId: chat.id })
    expect(userTexts(chat.id)).toHaveLength(1)
    expect(schedules.openCount()).toBe(0)
  })

  it('distinguishes a user cancellation from retirement at dispatch', async () => {
    const id = legacyRun('task', clock + HOUR)
    expect(schedules.cancel(id)).toMatchObject({ status: 'cancelled', error: null })
    clock += HOUR
    await due()
    expect(saved(id)?.error).toBeNull()
    expect(saved(id)?.attempts).toBe(0)
    expect(saved(id)?.settled_at).toBe(clock - HOUR)
    expect(daemon.spawns).toHaveLength(0)
  })

  it('retires future recurring occurrences at startup and keeps one-time and quota schedules open', async () => {
    const future = legacyRun('routine', clock + HOUR)
    const starting = legacyRun('routine', clock + HOUR, 'starting')
    const before = saved(future)
    const { row } = await queue('once', clock + HOUR)
    const limited = await limitedChat()
    await schedules.stop()
    serve()
    schedules.start()
    expect(saved(future)).toMatchObject({ target: before?.target, routine_id: before?.routine_id,
      not_before: clock + HOUR, attempts: 0, status: 'cancelled', error: 'routine-retired', settled_at: clock })
    expect(saved(starting)).toMatchObject({ attempts: 0, status: 'cancelled', error: 'routine-retired' })
    expect(schedules.list().map(r => r.id)).toContain(row.id)
    expect(schedules.openFor(limited.id).map(r => r.target.kind)).toEqual(['resume'])
    expect(schedules.openCount()).toBe(2)
    const archived = saved(future)
    schedules.clear()
    expect(saved(future)).toEqual(archived)
  })

  it('preserves settled historic runs across restart', async () => {
    const id = legacyRun('routine', null, 'started')
    const before = saved(id)
    await schedules.stop()
    serve()
    schedules.start()
    await due()
    expect(saved(id)).toEqual(before)
    expect(schedules.list()).toEqual([])
    expect(schedules.openCount()).toBe(0)
    expect(store.list()).toEqual([])
  })

  it('keeps new conversation and quota entries out of the retired routines table', async () => {
    const count = () => core.database().prepare('SELECT count(*) n FROM _legacy_routines').get()?.n
    expect(count()).toBe(0)
    const { chat, row } = await queue('later')
    const limited = await limitedChat()
    expect(schedules.openCount()).toBe(2)
    expect(schedules.openFor(chat.id).map(r => r.id)).toEqual([row.id])
    expect(schedules.openFor(limited.id)[0]?.target.kind).toBe('resume')
    expect(count()).toBe(0)
  })

  it('reorders only the named rows ahead of the rest', async () => {
    const a = await queue('A')
    const b = await queue('B')
    const c = await queue('C')
    schedules.reorder([c.row.id])
    expect(schedules.list().map(r => r.id)).toEqual([c.row.id, a.row.id, b.row.id])
    expect(saved(c.row.id)?.position).toBe(1)
    expect(saved(a.row.id)?.position).toBe(2)
    expect(saved(b.row.id)?.position).toBe(3)
    expect(schedules.openCount()).toBe(3)
  })

  it('dispatches a conversation only once when two clients request the same start', async () => {
    const { chat, row } = await queue('once')
    const result = await Promise.allSettled([schedules.runNow(row.id), schedules.runNow(row.id)])
    expect(result.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(run(row.id)?.status).toBe('started')
    expect(saved(row.id)?.attempts).toBe(0)
    expect(userTexts(chat.id)).toHaveLength(1)
    expect(schedules.openCount()).toBe(0)
  })

  it('keeps cancelled scheduled prompts out of the chat on reload', async () => {
    const { chat, row } = await queue('never send')
    schedules.cancel(row.id)
    await schedules.stop()
    serve()
    schedules.start()
    clock += HOUR
    await due()
    expect(run(row.id)).toMatchObject({ status: 'cancelled', error: null })
    expect(saved(row.id)?.conversation_id).toBeNull()
    expect(userTexts(chat.id)).toEqual([])
    expect(schedules.openFor(chat.id)).toEqual([])
  })

  it('preserves a postponed prompt after restart and uses the edited text', async () => {
    const { chat, row } = await queue('first')
    schedules.update(row.id, { text: 'second', notBefore: clock + 2 * HOUR })
    await schedules.stop()
    serve()
    await conversations.reconcile((await daemon.request('list', {})).sessions)
    schedules.start()
    clock += HOUR
    await due()
    expect(userTexts(chat.id)).toEqual([])
    expect(run(row.id)?.target).toMatchObject({ kind: 'conversation', text: 'second' })
    clock += HOUR
    await due()
    expect(run(row.id)?.status).toBe('started')
    expect(userTexts(chat.id)).toEqual([`${UNATTENDED_NOTE}\n\nsecond`])
  })

  it('cancels only the removed conversation when another chat is queued', async () => {
    const a = await queue('A')
    const b = await queue('B')
    schedules.conversationDeleted(a.chat.id)
    expect(run(a.row.id)?.error).toBe('conversation-not-found')
    expect(run(a.row.id)?.status).toBe('cancelled')
    expect(run(b.row.id)?.status).toBe('waiting')
    expect(schedules.openCount()).toBe(1)
    expect(schedules.openFor(b.chat.id).map(r => r.id)).toEqual([b.row.id])
  })

  it('clears recent history without discarding another waiting prompt', async () => {
    const a = await queue('A')
    const b = await queue('B')
    schedules.cancel(a.row.id)
    expect(schedules.list()).toHaveLength(2)
    schedules.clear()
    expect(saved(a.row.id)).toBeUndefined()
    expect(saved(b.row.id)?.status).toBe('waiting')
    expect(schedules.openCount()).toBe(1)
    expect(announced.map(r => r.id)).toEqual([b.row.id])
  })

  it('keeps a user message waiting when its resume binding is explicitly released', async () => {
    const { id, item } = await limitedChat()
    const converted = schedules.create({ kind: 'conversation', conversationId: id, text: 'finish writing' }, clock + HOUR)
    expect(schedules.runForLimit({ stageId: item.stageId, itemId: item.id })?.id).toBe(converted.id)
    expect(schedules.unbind(converted.id).target).toEqual({ kind: 'conversation', conversationId: id, text: 'finish writing' })
    expect(schedules.runForLimit({ stageId: item.stageId, itemId: item.id })).toBeNull()
    expect(saved(converted.id)?.status).toBe('waiting')
    expect(schedules.openFor(id)).toHaveLength(1)
  })

  it('does not edit the stored text of a quota resume', async () => {
    const { id, item } = await limitedChat()
    const [resume] = schedules.openFor(id)
    if (!resume) throw new Error('missing quota resume')
    expect(() => schedules.update(resume.id, { text: 'injected message' })).toThrow('only a conversation run sends a message')
    expect(schedules.openFor(id)[0]?.target.kind).toBe('resume')
    expect(statusOf(item)?.status).toBe('waiting')
    expect(continues(id)).toEqual([])
    expect(saved(resume.id)?.attempts).toBe(0)
  })

  it('uses the newest quota item when a later limit replaces an unsent resume', async () => {
    const { id, item } = await limitedChat()
    const earlier = schedules.openFor(id)[0]!
    const later = schedules.createResume(id, { stageId: item.stageId, itemId: 'limit:next' }, clock + HOUR)
    expect(later.id).not.toBe(earlier.id)
    expect(run(earlier.id)).toMatchObject({ status: 'cancelled', error: 'superseded' })
    expect(schedules.openFor(id).map(r => r.id)).toEqual([later.id])
    expect(schedules.runForLimit({ stageId: item.stageId, itemId: 'limit:next' })?.id).toBe(later.id)
    expect(schedules.openCount()).toBe(1)
  })

  it('a later user action releases only older quota resumes', async () => {
    const { id } = await limitedChat()
    const first = schedules.openFor(id)[0]!
    schedules.userActed(id, first.createdAt)
    expect(run(first.id)?.status).toBe('waiting')
    schedules.userActed(id, first.createdAt + 1)
    expect(run(first.id)?.status).toBe('cancelled')
    expect(saved(first.id)?.error).toBe('user-continued')
    expect(schedules.openFor(id)).toEqual([])
    expect(continues(id)).toHaveLength(0)
  })
})
