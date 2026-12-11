import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  agentDescriptor,
  limitOf,
  quotaVerdict,
  usageLevel,
  ScheduledRun,
  ScheduledTarget,
  type AgentKind,
  type AgentUsage,
  type Conversation,
  type LimitRef,
  type RequestedTarget,
  type UnattendedMode
} from '@conclave/protocol'
import { CONTINUE_TEXT } from './scheduled-prompt'
import { checkUnattended } from './agents'
import type { ConversationService } from './conversation-service'
import { Rejection } from './rejection'

const TICK_MS = 60_000
// The quota's clock and the provider's may disagree by a moment.
export const GRACE_MS = 5_000
// Nobody could say when the quota resets: look again after this long.
const UNKNOWN_RESET_MS = 15 * 60_000
// How long to wait after a start that did not go through, by how many have failed so far.
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]
const MAX_ATTEMPTS = 4
// A run started this long ago no longer holds its agent's turn for the next one.
const HOLD_MS = 24 * 60 * 60_000
// How long after a used-up quota comes back runs still go one at a time, spare quota or not:
// every run that waited for it is due at once.
const REFILL_MS = 30 * 60_000
// How long settled runs stay in the list, and at most how many; a resume, which nobody asked for,
// is cleared sooner.
const KEEP_SETTLED_MS = 7 * 24 * 60 * 60_000
const KEEP_SETTLED_RESUME_MS = 24 * 60 * 60_000
const KEEP_SETTLED = 50
// A resume that went out this recently and hit the limit again: the quota reading that let it go
// was wrong, so the next waits a while rather than trying every minute.
const RELIMIT_MS = 2 * 60_000
// Refusals that another try may get past: the agent is busy, or the daemon is not back yet.
const TRANSIENT = new Set(['chat-busy', 'conversation-running', 'daemon-unavailable'])

const SELECT = `SELECT id, target, title, agent, not_before AS notBefore, check_at AS checkAt, resets_at AS resetsAt,
  held_by AS heldBy, position, status, conversation_id AS conversationId, attempts, error, created_at AS createdAt, settled_at AS settledAt,
  routine_id AS routineId, due_at AS dueAt, finished_at AS finishedAt, outcome, seen_at AS seenAt
  FROM scheduled_runs`
const OPEN = "status IN ('waiting', 'starting')"
type Row = ScheduledRun & { checkAt: number | null; position: number }
// A run as the usage-limit card reads it: with when core looks at it next.
export type LimitRun = ScheduledRun & { checkAt: number | null }

function row(raw: Record<string, unknown>): Row {
  const target = ScheduledTarget.safeParse(JSON.parse(String(raw.target)))
  const run = ScheduledRun.parse({
    ...raw,
    target: target.success ? target.data : { kind: 'task', taskId: '' },
    status: target.success ? raw.status : 'cancelled'
  })
  return { ...run, checkAt: raw.checkAt === null ? null : Number(raw.checkAt), position: Number(raw.position) }
}

function publicRun({ checkAt: _checkAt, position: _position, ...run }: Row): ScheduledRun {
  return run
}

// The conversation a run goes on in: named by its target, or, for a routine's run, the one it
// opened, once it has.
function conversationOf(run: Pick<ScheduledRun, 'target' | 'conversationId'>): string | null {
  const { target } = run
  if (target.kind === 'task') return null
  if (target.kind === 'routine') return run.conversationId
  return target.conversationId
}

export type ScheduleDeps = {
  conversations: Pick<ConversationService, 'get' | 'continue' | 'send' | 'runScheduled' | 'sentRef' | 'capacityAvailable'> & Partial<Pick<ConversationService, 'leaveSpentAccount'>>
  usage: { list(): AgentUsage[]; refresh(): Promise<AgentUsage[]> }
  beforeQuotaWait?(agent: AgentKind): Promise<void>
  // The mode runs start in, as the user last set it.
  mode: () => UnattendedMode
  emit: (runs: ScheduledRun[]) => void
  // A run that answers a usage limit changed: the card for that limit says so (UsageLimitResumes).
  limitChanged: (conversationId: string, limit: LimitRef) => void
}

// Active conversations and quota resumes share a persistent queue and per-agent capacity limits.
export class ScheduleService {
  private readonly db: DatabaseSync
  private timer: ReturnType<typeof setInterval> | undefined
  private stopped = false
  private ticking: Promise<void> | null = null
  private queued: Promise<void> | null = null
  // When each agent's used-up quota came back, or is to; kept in memory only.
  private readonly refilledAt = new Map<AgentKind, number>()

  constructor(
    file: string,
    private readonly deps: ScheduleDeps,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  start(): void {
    // Recurring dispatch moved out of Core. Old future occurrences must not hold awake leases.
    const now = this.now()
    this.db.prepare(`UPDATE scheduled_runs SET status = 'cancelled', error = 'routine-retired', settled_at = ?, updated_at = ?
      WHERE ${OPEN} AND routine_id IS NOT NULL`).run(now, now)
    // A start core was making when it stopped: it went through, or it is tried again.
    for (const run of this.rows("WHERE status = 'starting'")) {
      const conversationId = this.startedIn(run)
      if (conversationId !== undefined) this.settle(run, { status: 'started', conversation_id: conversationId, settled_at: this.now() })
      else this.settle(run, { status: 'waiting', check_at: null })
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.timer)
    try { await this.ticking }
    finally { this.db.close() }
  }

  // Exclude archived routine history from the recent conversation queue.
  list(): ScheduledRun[] {
    const now = this.now()
    const open = this.rows(`WHERE ${OPEN} ORDER BY position`)
    const settled = this.rows(`WHERE NOT ${OPEN} AND routine_id IS NULL AND settled_at > ? ORDER BY settled_at DESC LIMIT ?`, now - KEEP_SETTLED_MS, KEEP_SETTLED * 4)
      .filter((run) => run.target.kind !== 'resume' || (run.settledAt ?? 0) > now - KEEP_SETTLED_RESUME_MS)
      .slice(0, KEEP_SETTLED)
    return [...open, ...settled].map(publicRun)
  }

  // Runs still to start, which keep the computer awake.
  openCount(): number {
    const found = this.db.prepare(`SELECT COUNT(*) AS count FROM scheduled_runs WHERE ${OPEN}`).get()
    return Number(found?.count ?? 0)
  }

  // A conversation run made where a resume waits takes the resume's place: the one run then both
  // continues the stopped turn and carries the user's message, under one id, so nothing goes twice.
  create(target: RequestedTarget, notBefore: number | null): ScheduledRun {
    const { title, agent } = this.describe(target)
    checkUnattended(agent)
    const resume = this.openFor(target.conversationId).find((run) => run.target.kind === 'resume')
    if (resume && resume.status === 'waiting') {
      this.settle(resume, {
        target: JSON.stringify({ ...target, resumes: limitOf(resume.target) }),
        not_before: notBefore, check_at: null, resets_at: null, attempts: 0, error: null
      })
      this.limitChanged(resume)
      void this.tick()
      return publicRun(this.found(resume.id))
    }
    const id = this.insert(target, title, agent, notBefore, this.lastPosition() + 1)
    void this.tick()
    return publicRun(this.found(id))
  }

  // Core's own plan for a turn the usage limit stopped: resume it once the limit lifts, ahead of
  // whatever else the agent has lined up, since it is work the user was at. Where a conversation
  // run already waits, that run takes the limit over instead. resetsAt is when the agent said the
  // limit lifts; without it the next pass asks the usage reading. switchedTo: the account the agent
  // was moved to, which has quota, so the run goes on at once.
  createResume(conversationId: string, limit: LimitRef, resetsAt: number | null, switchedTo?: string): ScheduledRun {
    const target: ScheduledTarget = { kind: 'resume', conversationId, ...limit, ...(switchedTo ? { switchedTo } : {}) }
    const { title, agent } = this.describe(target)
    checkUnattended(agent)
    const open = this.openFor(conversationId)
    const user = open.find((run) => run.target.kind === 'conversation')
    if (user) {
      this.settle(user, { target: JSON.stringify({ ...user.target, resumes: limit }) })
      this.limitChanged(user)
      return publicRun(this.found(user.id))
    }
    // A newer limit is the conversation's limit now.
    for (const earlier of open) if (earlier.status === 'waiting') this.settle(earlier, { status: 'cancelled', error: 'superseded', settled_at: this.now() }, false)
    // The limit may land before the resume that ran into it has even been marked started.
    const relimited = this.rows("WHERE status = 'starting' OR (status = 'started' AND settled_at > ?)", this.now() - RELIMIT_MS)
      .some((run) => run.target.kind === 'resume' && run.target.conversationId === conversationId)
    const notBefore = switchedTo ? null : relimited ? this.now() + UNKNOWN_RESET_MS : resetsAt === null ? null : resetsAt + GRACE_MS
    const first = this.db.prepare(`SELECT MIN(position) AS position FROM scheduled_runs WHERE ${OPEN}`).get()
    const id = this.insert(target, title, agent, notBefore, Number(first?.position ?? 1) - 1, resetsAt)
    void this.tick()
    return publicRun(this.found(id))
  }

  update(id: string, patch: { notBefore?: number | null; text?: string }): ScheduledRun {
    const run = this.waiting(id)
    const values: Record<string, SQLInputValue> = { check_at: null }
    if (patch.notBefore !== undefined) values.not_before = patch.notBefore
    if (patch.text !== undefined) {
      if (run.target.kind !== 'conversation') throw new Rejection('schedule-no-text', 'only a conversation run sends a message')
      values.target = JSON.stringify({ ...run.target, text: patch.text })
    }
    this.settle(run, values)
    void this.tick()
    return publicRun(this.found(id))
  }

  // The open runs named go in this order, ahead of any not named.
  reorder(ids: readonly string[]): void {
    const open = this.rows(`WHERE ${OPEN} ORDER BY position`)
    const named = ids.flatMap((id) => open.filter((run) => run.id === id))
    const ordered = [...named, ...open.filter((run) => !ids.includes(run.id))]
    const move = this.db.prepare('UPDATE scheduled_runs SET position = ?, updated_at = ? WHERE id = ?')
    ordered.forEach((run, index) => move.run(index + 1, this.now(), run.id))
    this.announce()
  }

  // reason: why, for the list and the card; none for the user's plain cancel.
  cancel(id: string, reason: string | null = null): ScheduledRun {
    const run = this.waiting(id)
    this.settle(run, { status: 'cancelled', error: reason, settled_at: this.now() })
    this.limitChanged(run)
    return publicRun(this.found(id))
  }

  // The user's run no longer answers the limit it took over; the limit is left to the user.
  unbind(id: string): ScheduledRun {
    const run = this.waiting(id)
    if (run.target.kind !== 'conversation' || !run.target.resumes) return publicRun(run)
    const { resumes, ...target } = run.target
    this.settle(run, { target: JSON.stringify(target) })
    this.deps.limitChanged(run.target.conversationId, resumes)
    return publicRun(this.found(id))
  }

  // Starts it now, not waiting for its time, its agent's quota or the agent's other runs: the user
  // may know better. Rejects with why it did not start.
  async runNow(id: string): Promise<ScheduledRun> {
    const run = this.waiting(id)
    if (run.target.kind === 'task' || run.target.kind === 'routine') {
      this.settle(run, { status: 'cancelled', error: this.goneReason(run), settled_at: this.now() })
      return publicRun(this.found(run.id))
    }
    if (!this.claim(run)) throw new Rejection('schedule-busy', 'this run is already starting')
    const failure = await this.attempt(run)
    if (failure) throw failure
    return publicRun(this.found(id))
  }

  clear(): void {
    this.db.prepare(`DELETE FROM scheduled_runs WHERE NOT ${OPEN} AND routine_id IS NULL`).run()
    this.announce()
  }

  // The runs still to go on in a conversation, in order.
  openFor(conversationId: string): LimitRun[] {
    return this.rows(`WHERE ${OPEN} AND json_extract(target, '$.conversationId') = ? ORDER BY position`, conversationId)
  }

  // The latest run that answers this limit, whichever way; null when core never planned for it.
  runForLimit(limit: LimitRef): LimitRun | null {
    return this.rows(`WHERE ((json_extract(target, '$.kind') = 'resume' AND json_extract(target, '$.stageId') = ? AND json_extract(target, '$.itemId') = ?)
      OR (json_extract(target, '$.resumes.stageId') = ? AND json_extract(target, '$.resumes.itemId') = ?))
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, limit.stageId, limit.itemId, limit.stageId, limit.itemId)[0] ?? null
  }

  // The user went on in the conversation themselves (a message, a stop): a resume from before
  // would now continue out of nowhere. One the user scheduled stays. A limit the user's own action
  // ran into comes after `since`, and stays.
  // A run that started there before no longer holds its agent: the turns now are the user's.
  userActed(conversationId: string, since: number): void {
    this.cancelFor((run) => run.target.kind === 'resume' && run.target.conversationId === conversationId && run.createdAt < since, 'user-continued')
    const released = this.db.prepare(`UPDATE scheduled_runs SET released_at = ?, updated_at = ?
      WHERE status = 'started' AND released_at IS NULL AND conversation_id = ? AND settled_at < ?`).run(since, this.now(), conversationId, since).changes
    if (released > 0) void this.tick()
  }

  // Handing off changes who answers; the old agent's limit is no longer the conversation's.
  conversationChanged(conversation: Pick<Conversation, 'id' | 'agent'>): void {
    this.cancelFor((run) => run.target.kind === 'resume' && run.target.conversationId === conversation.id && run.agent !== conversation.agent, 'agent-changed')
  }

  conversationDeleted(id: string): void {
    this.cancelFor((run) => conversationOf(run) === id, 'conversation-not-found')
  }

  // Tries what is due. One pass at a time: a slow start must not be raced by the next tick. One
  // asked for meanwhile runs once that pass is over, so a run just made or changed is not missed.
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.ticking) {
      this.queued ??= this.ticking.then(() => {
        this.queued = null
        return this.tick()
      })
      return this.queued
    }
    this.ticking = Promise.resolve().then(() => this.pass()).finally(() => {
      this.ticking = null
    })
    return this.ticking
  }

  quotaRestored(agent: AgentKind): void {
    this.db.prepare(`UPDATE scheduled_runs SET check_at = NULL,
      not_before = CASE WHEN json_extract(target,'$.kind') = 'resume' AND not_before = resets_at + ? THEN NULL ELSE not_before END,
      resets_at = NULL WHERE status = 'waiting' AND agent = ? AND (resets_at IS NOT NULL OR error IS NULL)`).run(GRACE_MS, agent)
    void this.tick()
  }

  private async pass(): Promise<void> {
    if (this.stopped) return
    const now = this.now()
    if (this.deps.beforeQuotaWait) {
      const checked = new Set<AgentKind>()
      for (const run of this.rows("WHERE status = 'waiting' ORDER BY position")) {
        const quotaDelay = run.target.kind === 'resume' && run.resetsAt !== null && run.notBefore === run.resetsAt + GRACE_MS
        if ((!quotaDelay && run.notBefore !== null && run.notBefore > now) || this.historicalRoute(run)) continue
        const agent = this.agentOf(run)
        if (agent && !checked.has(agent) && this.exhausted(agent) && !this.holder(agent)) {
          checked.add(agent)
          await this.deps.beforeQuotaWait(agent)
          if (this.stopped) return
        }
      }
    }
    const due = this.rows("WHERE status = 'waiting' AND (not_before IS NULL OR not_before <= ?) AND (check_at IS NULL OR check_at <= ?) ORDER BY position", now, now)
    if (due.length === 0) return
    // Only a reading taken now tells whether a quota has really reset.
    await this.deps.usage.refresh().catch(() => [])
    if (this.stopped) return
    // An agent goes on with one run at a time, unless it has quota to spare; even then one starts
    // a pass, so the next reading counts it. The run each agent's next waits behind:
    const held = new Map<AgentKind, Row>()
    for (const run of due) {
      const agent = this.agentOf(run)
      if (agent === null) {
        this.settle(run, { status: 'cancelled', error: this.goneReason(run), settled_at: this.now() })
        this.limitChanged(run)
        continue
      }
      if (!agentDescriptor(agent).capabilities.unattended) {
        this.settle(run, { status: 'failed', error: 'agent-unattended-unsupported', settled_at: this.now() })
        this.limitChanged(run)
        continue
      }
      if (this.historicalRoute(run)) {
        this.settle(run, { status: 'failed', error: 'model-providers-retired', settled_at: this.now() })
        this.limitChanged(run)
        continue
      }
      const exhausted = this.exhausted(agent)
      if (exhausted) {
        const resetsAt = exhausted.resetsAt
        this.refilledAt.set(agent, Math.max(this.refilledAt.get(agent) ?? 0, resetsAt ?? this.now()))
        this.settle(run, { agent, resets_at: resetsAt, held_by: null, check_at: resetsAt !== null && resetsAt > this.now() ? resetsAt + GRACE_MS : this.now() + UNKNOWN_RESET_MS })
        this.limitChanged(run)
        continue
      }
      const holder = held.get(agent) ?? (this.spare(agent) ? null : this.holder(agent))
      if (holder) {
        held.set(agent, holder)
        this.holdBehind(run, holder.title)
        continue
      }
      const conversationId = conversationOf(run)
      if (!this.deps.conversations.capacityAvailable(agent, conversationId ?? undefined)) {
        this.holdBehind(run, null)
        continue
      }
      held.set(agent, run)
      // The row, not this copy, carries the agent chosen now: the start reads it back.
      const current = agent === run.agent ? run : (this.settle(run, { agent }), this.found(run.id))
      if (this.claim(current)) await this.attempt(current)
    }
  }

  // Why a run has nothing left to spend an agent on.
  private goneReason(run: Row): string {
    const { target } = run
    if (target.kind === 'task') return 'task-retired'
    if (target.kind === 'routine') return 'routine-retired'
    return 'conversation-not-found'
  }

  // Returns why the start did not go through, or null once it did.
  private async attempt(run: Row): Promise<Rejection | Error | null> {
    try {
      const conversationId = await this.fire(run)
      this.settle(run, { status: 'started', conversation_id: conversationId, settled_at: this.now(), error: null })
      this.limitChanged(run)
      return null
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown))
      const reason = error instanceof Rejection ? error.reason : error.message
      if (reason === 'agent-capacity' || reason === 'run-in-progress') {
        this.settle(run, { status: 'waiting', error: reason, check_at: this.now() + TICK_MS })
        this.limitChanged(run)
        return error
      }
      const attempts = run.attempts + 1
      if ((error instanceof Rejection && !TRANSIENT.has(error.reason)) || attempts >= MAX_ATTEMPTS) {
        this.settle(run, { status: 'failed', attempts, error: reason, settled_at: this.now() })
      } else {
        this.settle(run, { status: 'waiting', attempts, error: reason, check_at: this.now() + (BACKOFF_MS[attempts - 1] ?? UNKNOWN_RESET_MS) })
      }
      this.limitChanged(run)
      return error
    }
  }

  // Starts the run; resolves to the conversation it went on in.
  private async fire(run: Row): Promise<string | null> {
    const mode = this.deps.mode()
    const bypass = mode === 'bypass' ? true : undefined
    const { target } = run
    if (target.kind === 'routine' || target.kind === 'task') throw new Rejection(this.goneReason(run))
    const conversation = this.deps.conversations.get(target.conversationId)
    if (target.kind === 'resume') {
      // As the user would: the agent readied as it was, then told to go on, on the account its
      // agent is on now where the limit moved it.
      await this.deps.conversations.leaveSpentAccount?.(conversation.id)
      await this.deps.conversations.continue(conversation.id)
      await this.deps.conversations.send(conversation.id, CONTINUE_TEXT, [], false, false, scheduleRef(run))
      return conversation.id
    }
    const ready = () => this.deps.conversations.continue(conversation.id, bypass)
    // A run that took a limit over continues the stopped turn, not the plan.
    const text = target.text || (target.resumes ? CONTINUE_TEXT : '')
    await this.deps.conversations.runScheduled(conversation.id, text, target.images ?? [], mode, ready, scheduleRef(run), target.references)
    return conversation.id
  }

  // Where a run core was starting when it stopped went on, or undefined when it did not.
  private startedIn(run: Row): string | null | undefined {
    const { target } = run
    if (target.kind === 'task' || target.kind === 'routine') return undefined
    const { conversationId } = target
    try {
      // A resume from before resumes were scheduled runs went out under its old name.
      const refs = target.kind === 'resume' ? [scheduleRef(run), `usage-limit:${run.id}`] : [scheduleRef(run)]
      return refs.some((ref) => this.deps.conversations.sentRef(conversationId, ref, run.createdAt)) ? conversationId : undefined
    } catch {
      return undefined
    }
  }

  private describe(target: Extract<ScheduledTarget, { conversationId: string }>): { title: string; agent: AgentKind } {
    const conversation = this.deps.conversations.get(target.conversationId)
    return { title: conversation.title, agent: conversation.agent }
  }

  private insert(target: ScheduledTarget, title: string, agent: AgentKind, notBefore: number | null, position: number, resetsAt: number | null = null): string {
    const id = randomUUID()
    const at = this.now()
    this.db.prepare(`INSERT INTO scheduled_runs (id, target, title, agent, not_before, resets_at, position, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`)
      .run(id, JSON.stringify(target), title, agent, notBefore, resetsAt, position, at, at)
    this.announce()
    const run = this.found(id)
    this.limitChanged(run)
    return id
  }

  private lastPosition(): number {
    const last = this.db.prepare('SELECT MAX(position) AS position FROM scheduled_runs').get()
    return Number(last?.position ?? 0)
  }

  private agentOf({ target }: Row): AgentKind | null {
    if (target.kind === 'task' || target.kind === 'routine') return null
    return this.conversation(target.conversationId)?.agent ?? null
  }

  // The run of this agent still at work, if any: the next waits for its turn to end. Once the user
  // carries its conversation on, the turns there are theirs and hold nothing.
  private holder(agent: AgentKind): Row | null {
    return this.rows("WHERE status = 'started' AND agent = ? AND settled_at > ? AND released_at IS NULL", agent, this.now() - HOLD_MS)
      .find((run) => run.conversationId !== null && this.conversation(run.conversationId)?.chat?.turn === 'running') ?? null
  }

  // Whether the agent's quota has room for runs side by side: a fresh reading of it, well clear of
  // the cap, and not just back from used up.
  private spare(agent: AgentKind): boolean {
    const now = this.now()
    const verdict = quotaVerdict(this.deps.usage.list().find((usage) => usage.agent === agent), now)
    if (verdict.state !== 'ok' || verdict.stale || !verdict.window || usageLevel(verdict.window.usedPercent) !== 'normal') return false
    return now - (this.refilledAt.get(agent) ?? 0) >= REFILL_MS
  }

  // Says which run this one waits behind, writing only a change: the pass runs every minute.
  private holdBehind(run: Row, title: string | null): void {
    if ((run.heldBy ?? null) !== title) this.settle(run, { held_by: title })
  }

  private historicalRoute(run: Row): boolean {
    const id = conversationOf(run)
    return id !== null && this.conversation(id)?.modelProvider != null
  }

  private exhausted(agent: AgentKind): { resetsAt: number | null } | null {
    const verdict = quotaVerdict(this.deps.usage.list().find((usage) => usage.agent === agent), this.now())
    return verdict.state === 'exhausted' ? { resetsAt: verdict.window?.resetsAt ?? null } : null
  }

  private cancelFor(matches: (run: Row) => boolean, reason: string): void {
    const runs = this.rows("WHERE status = 'waiting'").filter(matches)
    for (const run of runs) {
      this.settle(run, { status: 'cancelled', error: reason, settled_at: this.now() }, false)
      this.limitChanged(run)
    }
    if (runs.length > 0) this.announce()
  }

  // Takes the run for one start; whoever loses the race (two clients, the timer) does nothing.
  private claim(run: Row): boolean {
    const claimed = this.db
      .prepare("UPDATE scheduled_runs SET status = 'starting', held_by = NULL, updated_at = ? WHERE id = ? AND status = 'waiting'")
      .run(this.now(), run.id).changes === 1
    if (claimed) {
      this.announce()
      this.limitChanged(run)
    }
    return claimed
  }

  private waiting(id: string): Row {
    const run = this.found(id)
    if (run.status !== 'waiting') throw new Rejection('schedule-settled', 'this run is no longer waiting')
    return run
  }

  private found(id: string): Row {
    const run = this.rows('WHERE id = ?', id)[0]
    if (!run) throw new Rejection('schedule-not-found', `no scheduled run ${id}`)
    return run
  }

  private conversation(id: string): Conversation | null {
    try {
      return this.deps.conversations.get(id)
    } catch {
      return null
    }
  }

  private settle(run: Pick<Row, 'id'>, values: Record<string, SQLInputValue>, announce = true): void {
    const keys = Object.keys(values)
    this.db
      .prepare(`UPDATE scheduled_runs SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((key) => values[key] ?? null), this.now(), run.id)
    if (announce) this.announce()
  }

  private announce(): void {
    this.deps.emit(this.list())
  }

  // The card for the limit a run answers, if it answers one, hears of the change.
  private limitChanged(run: Pick<ScheduledRun, 'target' | 'conversationId'>): void {
    const limit = limitOf(run.target)
    const conversationId = conversationOf(run)
    if (limit && conversationId) this.deps.limitChanged(conversationId, limit)
  }

  private rows(where: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(`${SELECT} ${where}`).all(...values).map(row)
  }

}

// Names the message a conversation run sends, so a start retried after a restart is not sent twice.
function scheduleRef(run: Pick<ScheduledRun, 'id'>): string {
  return `schedule:${run.id}`
}
