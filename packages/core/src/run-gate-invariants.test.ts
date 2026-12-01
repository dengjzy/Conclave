import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TaskContractFields,
  type AgentKind,
  type ChatItem,
  type CheckResult,
  type CheckSpec,
  type Conversation,
  type Flow,
  type RatchetDirection,
  type Task,
  type TaskContract
} from '@conclave/protocol'
import { FlowService } from './flow-service'
import { FlowStore } from './flow-store'
import { parseRatchetMetrics } from './flow-policy'
import { TaskStore } from './task-store'

type FlowTasks = ConstructorParameters<typeof FlowService>[1]
type FlowChats = ConstructorParameters<typeof FlowService>[2]

type Prng = {
  next(): number
  int(min: number, max: number): number
  bool(probability?: number): boolean
  pick<T>(items: readonly T[]): T
}

function createPrng(seed: number): Prng {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    bool: (probability = 0.5) => next() < probability,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  }
}

async function runWithSeed(seed: number, label: string, body: (rng: Prng) => Promise<void>): Promise<void> {
  try {
    await body(createPrng(seed))
  } catch (error) {
    console.error(`[flow-invariants] ${label} failed (seed=${seed})`)
    throw error
  }
}

type PlannedCheckOutcome =
  | { kind: 'no-executable' }
  | { kind: 'throw'; message: string }
  | { kind: 'pass'; results: CheckResult[]; metricScore: number | null }
  | { kind: 'fail'; failureKind: 'compile' | 'test' | 'environment'; results: CheckResult[] }

type CheckExecution = {
  step: number
  results: CheckResult[] | null
  extraEnv: Readonly<Record<string, string>> | undefined
}

async function advanceWallClockAfter(minExclusiveMs: number): Promise<number> {
  while (Date.now() <= minExclusiveMs) {
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
  return Date.now()
}

function makePassResult(command: string, required: boolean, tail = 'ok'): CheckResult {
  return {
    repo: '/repo',
    command,
    required,
    status: 'pass',
    exitCode: 0,
    durationMs: 3,
    tail,
    signature: `pass:${command}`,
    failures: [],
    flaky: false
  }
}

function makeFailResult(
  command: string,
  required: boolean,
  failureKind: 'compile' | 'test' | 'environment',
  signature: string
): CheckResult {
  if (failureKind === 'environment') {
    return {
      repo: '/repo',
      command,
      required,
      status: 'blocked',
      exitCode: 127,
      durationMs: 2,
      tail: 'cargo: command not found\nError: SERVICE_API_KEY is not set',
      signature,
      failures: ['cargo: command not found'],
      flaky: false
    }
  }
  if (failureKind === 'compile') {
    return {
      repo: '/repo',
      command,
      required,
      status: 'fail',
      exitCode: 2,
      durationMs: 4,
      tail: 'src/index.ts(1,1): error TS2304: Cannot find name foo',
      signature,
      failures: ['error TS2304: Cannot find name foo'],
      flaky: false
    }
  }
  return {
    repo: '/repo',
    command,
    required,
    status: 'fail',
    exitCode: 1,
    durationMs: 5,
    tail: 'AssertionError: expected 1 to equal 2',
    signature,
    failures: ['AssertionError: expected 1 to equal 2'],
    flaky: false
  }
}

function createHarness(
  store: FlowStore,
  taskId: string,
  contract: TaskContract,
  initialAgent: AgentKind = 'claude'
) {
  const conversationId = randomUUID()
  const now = Date.now()
  let task: Task = {
    id: taskId,
    title: `Invariant task ${taskId}`,
    slug: null,
    details: 'Verify flow invariants',
    status: 'pending',
    repos: [{ path: '/repo', worktreePath: '/tmp/wt-repo', branch: 'task/inv', startRef: null, start: null }],
    dependsOn: [],
    agent: initialAgent,
    derivedFrom: null,
    abandonReason: null,
    attempts: [],
    source: null,
    sourceSnapshot: null,
    images: [],
    awaitingInput: false,
    conversationId: null,
    plan: null,
    launch: {},
    createdAt: now,
    updatedAt: now
  }

  let conversation: Conversation = {
    id: conversationId,
    title: 'Flow invariant chat',
    titleLocked: false,
    agent: initialAgent,
    workspacePath: '/tmp/wt-repo',
    projectPaths: ['/repo'],
    managedWorkspace: true,
    sessionId: null,
    createdAt: now,
    updatedAt: now,
    chat: { turn: 'idle' },
    mcpServers: []
  }

  const items: ChatItem[] = []
  let lastTurnAt = now - 1
  let currentStep = 0
  let worktreeHead = 'base-0000000'
  let checkpointSeq = 0
  const knownCommits = new Set<string>([worktreeHead])
  const checkpoints: Array<{ commit: string; message: string; step: number }> = []
  const rollbacks: Array<{ commit: string; step: number }> = []
  const checkExecutions: CheckExecution[] = []
  const sends: string[] = []
  const handoffs: AgentKind[] = []
  let submits = 0
  let authorizingCheckOnSubmit: CheckExecution | null = null
  let changedCount = 0
  let plannedOutcome: PlannedCheckOutcome = contract.verification.checks.length > 0
    ? { kind: 'pass', results: [makePassResult(contract.verification.checks[0]!.command, true)], metricScore: null }
    : { kind: 'no-executable' }

  const tasks: FlowTasks = {
    get: () => task,
    create: (fields) => {
      task = {
        ...task,
        title: fields.title,
        details: fields.details ?? '',
        agent: fields.agent ?? task.agent
      }
      return task
    },
    start: async () => {
      task = { ...task, status: 'running', conversationId }
      return task
    },
    attachConversation: (_id, convId) => {
      task = { ...task, status: 'running', conversationId: convId }
      return task
    },
    assignAgent: (_id, agent) => {
      task = { ...task, agent }
      return task
    },
    handoff: async (_id, agent) => {
      handoffs.push(agent)
      task = { ...task, agent }
      conversation = { ...conversation, agent }
      return task
    },
    contract: () => contract,
    check: async (_id, _hiddenTests, extraEnv) => {
      await advanceWallClockAfter(lastTurnAt)
      if (plannedOutcome.kind === 'throw') {
        throw new Error(plannedOutcome.message)
      }
      const results = plannedOutcome.kind === 'no-executable' ? null : plannedOutcome.results
      checkExecutions.push({ step: currentStep, results, extraEnv })
      return results
    },
    submit: () => {
      submits += 1
      authorizingCheckOnSubmit = checkExecutions.at(-1) ?? null
      task = { ...task, status: 'review' }
      return task
    },
    checkpointWorktree: (_id, message) => {
      checkpointSeq += 1
      const commit = `${checkpointSeq.toString(16).padStart(7, '0')}abcdef`
      knownCommits.add(commit)
      worktreeHead = commit
      checkpoints.push({ commit, message, step: currentStep })
      return commit
    },
    restoreWorktreeCheckpoint: (_id, commit) => {
      if (!knownCommits.has(commit)) return false
      worktreeHead = commit
      rollbacks.push({ commit, step: currentStep })
      return true
    }
  }

  const chats: FlowChats = {
    get: () => conversation,
    send: async (_id, text) => {
      sends.push(text)
    },
    chatPage: () => ({ items, before: null }),
    interrupt: async () => {},
    stop: async () => conversation,
    setMcpServers: (_id, servers) => {
      conversation = { ...conversation, mcpServers: servers ? [...servers] : null }
      return conversation
    }
  }

  const service = new FlowService(store, tasks, chats, {
    changed: () => { changedCount += 1 }
  })

  return {
    service,
    conversationId,
    setStep: (step: number) => { currentStep = step },
    setTurnActivity: (turn: 'idle' | 'running' | 'awaiting') => {
      conversation = { ...conversation, chat: { turn } }
    },
    setPlannedOutcome: (outcome: PlannedCheckOutcome) => {
      plannedOutcome = outcome
    },
    completeTurn: async (state: 'completed' | 'failed' | 'interrupted' = 'completed', error: string | null = null): Promise<ChatItem> => {
      const at = await advanceWallClockAfter(lastTurnAt)
      lastTurnAt = at
      worktreeHead = `dirty-step-${currentStep}-${items.length + 1}`
      const item: ChatItem = {
        kind: 'turn',
        id: randomUUID(),
        stageId: 'stage-1',
        revision: 1,
        at,
        state,
        error,
        durationMs: 10
      }
      items.push(item)
      conversation = { ...conversation, chat: { turn: 'idle' } }
      return item
    },
    syncClockBeforeFlowTransition: async () => {
      await advanceWallClockAfter(lastTurnAt)
    },
    getWorktreeHead: () => worktreeHead,
    getLastTurnAt: () => lastTurnAt,
    getChangedCount: () => changedCount,
    getSubmits: () => submits,
    getAuthorizingCheckOnSubmit: () => authorizingCheckOnSubmit,
    checkpoints,
    rollbacks,
    checkExecutions,
    sends,
    handoffs
  }
}

function buildRandomScore(rng: Prng, direction: RatchetDirection, prevBest: number | null, target: number | null): number {
  const mode = rng.pick(['improve', 'regress', 'tie', 'wild'] as const)
  if (prevBest === null || mode === 'wild') {
    const raw = rng.int(-50, 200) + rng.int(0, 3) * 0.25
    return Number(raw.toFixed(2))
  }
  if (mode === 'tie') return prevBest
  const delta = Number((rng.int(1, 25) + rng.int(0, 3) * 0.25).toFixed(2))
  if (mode === 'improve') {
    const candidate = direction === 'maximize' ? prevBest + delta : prevBest - delta
    if (target !== null && rng.bool(0.2)) {
      return direction === 'maximize' ? Math.max(candidate, target) : Math.min(candidate, target)
    }
    return Number(candidate.toFixed(2))
  }
  return Number((direction === 'maximize' ? prevBest - delta : prevBest + delta).toFixed(2))
}

function buildOutcomeForRatchet(
  rng: Prng,
  direction: RatchetDirection,
  prevBest: number | null,
  target: number | null,
  checks: readonly CheckSpec[],
  baselineSig: string | null,
  step: number
): PlannedCheckOutcome {
  const roll = rng.next()
  if (roll < 0.62) {
    const omitMetric = rng.bool(0.08)
    const score = omitMetric ? null : buildRandomScore(rng, direction, prevBest, target)
    const reachGoal = score !== null && rng.bool(0.08)
    const tail = score === null
      ? 'all checks ok'
      : reachGoal
        ? `METRIC_SCORE=${score}\nGOAL_REACHED=true`
        : `METRIC_SCORE=${score}`

    const results: CheckResult[] = checks.map((check, idx) => {
      if (idx === 0) return makePassResult(check.command, check.required, tail)
      if (!check.required && rng.bool(0.4)) {
        return makeFailResult(check.command, false, 'test', `opt-fail-${step}-${idx}`)
      }
      return makePassResult(check.command, check.required, 'ok')
    })

    if (baselineSig && rng.bool(0.35)) {
      results.push(makeFailResult('pnpm lint:legacy', true, 'test', baselineSig))
    }

    return { kind: 'pass', results, metricScore: score }
  }

  const failureKind = rng.pick(['compile', 'test', 'environment'] as const)
  const repeatSig = rng.bool(0.15)
  const sig = repeatSig ? `repeated-${failureKind}` : `fail-${step}-${failureKind}`
  const requiredIdx = checks.findIndex((c) => c.required)
  const targetIdx = requiredIdx >= 0 ? requiredIdx : 0

  const results = checks.map((check, idx) => (
    idx === targetIdx
      ? makeFailResult(check.command, true, failureKind, sig)
      : makePassResult(check.command, check.required, 'METRIC_SCORE=999')
  ))
  return { kind: 'fail', failureKind, results }
}

function assertGateSoundness(
  flow: Flow,
  contract: TaskContract,
  submits: number,
  authorizingCheck: CheckExecution | null,
  context: string
): void {
  expect(submits, `${context} multiple submits`).toBeLessThanOrEqual(1)
  expect(flow.state === 'review', `${context} review/submit mismatch`).toBe(submits > 0)

  if (flow.state === 'review' || submits > 0) {
    expect(authorizingCheck, `${context} submitted without running check`).not.toBeNull()
    const results = authorizingCheck?.results ?? null
    expect(results, `${context} submitted when check returned null`).not.toBeNull()
    expect(results!.length, `${context} submitted with 0 executable checks`).toBeGreaterThanOrEqual(1)

    const baseline = new Set(contract.verification.baseline)
    for (const result of results!) {
      if (result.required !== false && !baseline.has(result.signature)) {
        expect(result.status, `${context} required non-baseline check ${result.command} did not pass`).toBe('pass')
      }
    }
  }
}

describe('FlowService state-machine invariants', () => {
  let dir: string
  let store: FlowStore

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'conclave-flow-inv-'))
    const db = path.join(dir, 'conclave.db')
    new TaskStore(db).close()
    store = new FlowStore(db)
  })

  afterEach(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('monotonic ratchet, exact checkpoint rollback, and gate soundness across >= 110 multi-step randomized sequences', async () => {
    const seed = 0x6f718293
    const SEQUENCE_COUNT = 120

    await runWithSeed(seed, 'ratchet-and-lifecycle', async (rng) => {
      let sawMaximize = false
      let sawMinimize = false
      let sawRollback = false
      let sawEnvSupply = false
      let sawCancel = false
      let sawReview = false

      for (let seq = 0; seq < SEQUENCE_COUNT; seq++) {
        expect(store.list(), `seed=${seed} seq=${seq} dirty store`).toEqual([])

        const taskId = `task-ratchet-${seq}`
        const direction: RatchetDirection = seq % 2 === 0 ? 'maximize' : 'minimize'
        if (direction === 'maximize') sawMaximize = true
        else sawMinimize = true

        const hasTarget = rng.bool(0.55)
        const target = hasTarget ? (direction === 'maximize' ? rng.int(80, 150) : rng.int(-20, 20)) : null
        const maxAttempts = rng.int(3, 7)
        const baselineSig = rng.bool(0.35) ? `baseline-known-${seq}` : null

        const checks: CheckSpec[] = [
          { repo: '/repo', command: 'pnpm bench', timeoutMs: 60_000, required: true },
          ...(rng.bool(0.5) ? [{ repo: '/repo', command: 'pnpm lint:optional', timeoutMs: 60_000, required: false }] : [])
        ]

        const contract: TaskContract = {
          ...TaskContractFields.parse({
            verification: {
              checks,
              baseline: baselineSig ? [baselineSig] : [],
              ratchet: { direction, target }
            },
            constraints: { maxAttempts, maxWallClockMs: 1_800_000 }
          }),
          updatedAt: 0
        }

        const candidates: readonly AgentKind[] = rng.bool(0.5) ? ['claude', 'codex'] : ['claude']
        const harness = createHarness(store, taskId, contract, 'claude')
        const started = await harness.service.start(taskId, false, candidates)

        try {
          const stepCount = rng.int(6, 12)
          for (let step = 1; step <= stepCount; step++) {
            harness.setStep(step)
            const prevFlow = store.get(started.id)
            const prevBestScore = prevFlow.bestScore ?? null
            const prevBestCommit = prevFlow.bestCommit ?? null
            const prevCheckpoints = harness.checkpoints.length
            const prevRollbacks = harness.rollbacks.length
            const prevCheckExecs = harness.checkExecutions.length
            const prevSubmits = harness.getSubmits()
            const stepContext = `seed=${seed} seq=${seq} step=${step} dir=${direction} state=${prevFlow.state}`

            let expectedCheckOutcome: PlannedCheckOutcome | null = null

            if (prevFlow.state === 'review' || prevFlow.state === 'cancelled' || prevFlow.state === 'failed') {
              await harness.service.reconcile()
            } else if (prevFlow.state === 'waiting_environment') {
              if (rng.bool(0.1)) {
                await harness.service.control(started.id, 'cancel')
                sawCancel = true
              } else {
                await harness.syncClockBeforeFlowTransition()
                const secret = `sk-env-${seq}-${step}`
                const supplied = await harness.service.supplyEnvironment(started.id, {
                  env: { SERVICE_API_KEY: secret },
                  mcpServers: rng.bool(0.5) ? ['env-tools'] : undefined,
                  note: 'supplied'
                })
                expect(supplied.demand, stepContext).toBeNull()
                expect(supplied.note ?? '', stepContext).not.toContain(secret)
                sawEnvSupply = true
              }
            } else if (prevFlow.state === 'paused') {
              if (rng.bool(0.25)) {
                await harness.service.control(started.id, 'cancel')
                sawCancel = true
              } else {
                await harness.syncClockBeforeFlowTransition()
                await harness.service.control(started.id, 'resume')
              }
            } else {
              // prevFlow.state === 'running'
              const actionRoll = rng.next()
              if (actionRoll < 0.08) {
                await harness.service.control(started.id, 'cancel')
                sawCancel = true
              } else if (actionRoll < 0.16) {
                // Reconcile without a new turn: must safely no-op.
                await harness.service.reconcile()
              } else if (actionRoll < 0.22) {
                await harness.completeTurn(rng.pick(['failed', 'interrupted'] as const), 'turn aborted')
                await harness.service.reconcile()
              } else {
                const outcome = buildOutcomeForRatchet(rng, direction, prevBestScore, target, checks, baselineSig, step)
                expectedCheckOutcome = outcome
                harness.setPlannedOutcome(outcome)
                const turnItem = await harness.completeTurn('completed')
                if (rng.bool(0.35)) {
                  const changedBefore = harness.getChangedCount()
                  harness.service.observe(harness.conversationId, [turnItem])
                  await expect.poll(() => harness.getChangedCount(), { timeout: 2000 }).toBeGreaterThan(changedBefore)
                } else {
                  await harness.service.reconcile()
                }
              }
            }

            const afterFlow = store.get(started.id)

            // 1. Monotonic Ratchet invariant
            if (prevBestScore !== null) {
              expect(afterFlow.bestScore, `${stepContext} bestScore vanished`).not.toBeNull()
              if (direction === 'maximize') {
                expect(afterFlow.bestScore!, `${stepContext} maximize bestScore decreased`).toBeGreaterThanOrEqual(prevBestScore)
              } else {
                expect(afterFlow.bestScore!, `${stepContext} minimize bestScore increased`).toBeLessThanOrEqual(prevBestScore)
              }
            }

            // 2. Exact Checkpoint Rollback invariant
            if (harness.checkExecutions.length > prevCheckExecs && expectedCheckOutcome?.kind === 'pass') {
              const latestExec = harness.checkExecutions.at(-1)!
              const parsed = parseRatchetMetrics(latestExec.results ?? [])
              if (parsed.metricScore !== null) {
                const isImprovement = prevBestScore === null
                  || (direction === 'maximize' ? parsed.metricScore > prevBestScore : parsed.metricScore < prevBestScore)

                if (isImprovement) {
                  expect(afterFlow.bestScore, `${stepContext} improvement did not update bestScore`).toBe(parsed.metricScore)
                  expect(harness.checkpoints.length, `${stepContext} improvement did not checkpoint`).toBe(prevCheckpoints + 1)
                  expect(afterFlow.bestCommit, `${stepContext} bestCommit mismatch`).toBe(harness.checkpoints.at(-1)!.commit)
                } else if (prevBestCommit !== null) {
                  expect(harness.rollbacks.length, `${stepContext} regression did not roll back`).toBe(prevRollbacks + 1)
                  expect(harness.rollbacks.at(-1)!.commit, `${stepContext} rolled back to wrong commit`).toBe(prevBestCommit)
                  expect(harness.getWorktreeHead(), `${stepContext} worktree not restored to bestCommit`).toBe(prevBestCommit)
                  expect(afterFlow.bestCommit, `${stepContext} bestCommit changed on regression`).toBe(prevBestCommit)
                  expect(afterFlow.bestScore, `${stepContext} bestScore changed on regression`).toBe(prevBestScore)
                  sawRollback = true
                }
              } else {
                expect(afterFlow.bestScore ?? null, `${stepContext} missing metric mutated bestScore`).toBe(prevBestScore)
                expect(harness.checkpoints.length, `${stepContext} missing metric created checkpoint`).toBe(prevCheckpoints)
              }
            } else if (expectedCheckOutcome?.kind === 'fail') {
              // Failing checks must never update bestScore or create checkpoints
              expect(afterFlow.bestScore ?? null, `${stepContext} failed check mutated bestScore`).toBe(prevBestScore)
              expect(harness.checkpoints.length, `${stepContext} failed check created checkpoint`).toBe(prevCheckpoints)
            }

            // 3. Gate Soundness invariant
            if (afterFlow.state === 'cancelled') {
              expect(harness.getSubmits(), `${stepContext} cancelled flow submitted`).toBe(prevSubmits)
            }
            if (afterFlow.state === 'review') sawReview = true
            assertGateSoundness(afterFlow, contract, harness.getSubmits(), harness.getAuthorizingCheckOnSubmit(), stepContext)
          }
        } finally {
          harness.service.close()
          store.remove(taskId)
        }
      }

      expect(sawMaximize).toBe(true)
      expect(sawMinimize).toBe(true)
      expect(sawRollback).toBe(true)
      expect(sawEnvSupply).toBe(true)
      expect(sawCancel).toBe(true)
      expect(sawReview).toBe(true)
    })
  }, 60_000)

  it('gate soundness under zero-check, optional/baseline checks, check errors, and terminal state transitions (>= 50 sequences)', async () => {
    const seed = 0x718293a4
    const SEQUENCE_COUNT = 50

    await runWithSeed(seed, 'gate-soundness-edge-cases', async (rng) => {
      let sawEmptyCheckReject = false
      let sawThrowReject = false
      let sawRequiredFailReject = false
      let sawBaselinePassReview = false

      for (let seq = 0; seq < SEQUENCE_COUNT; seq++) {
        expect(store.list(), `seed=${seed} seq=${seq} dirty store`).toEqual([])

        const taskId = `task-gate-${seq}`
        const emptyContract = seq % 5 === 0
        const baselineSig = `preexisting-${seq}`
        const checks: CheckSpec[] = emptyContract
          ? []
          : [
              { repo: '/repo', command: 'pnpm test', timeoutMs: 60_000, required: true },
              { repo: '/repo', command: 'pnpm lint', timeoutMs: 60_000, required: false }
            ]

        const contract: TaskContract = {
          ...TaskContractFields.parse({
            verification: {
              checks,
              baseline: [baselineSig]
            },
            constraints: { maxAttempts: rng.int(2, 5), maxWallClockMs: 1_800_000 }
          }),
          updatedAt: 0
        }

        const harness = createHarness(store, taskId, contract, 'claude')
        const started = await harness.service.start(taskId, false, ['claude', 'codex'])

        try {
          const steps = rng.int(4, 8)
          for (let step = 1; step <= steps; step++) {
            harness.setStep(step)
            const prevFlow = store.get(started.id)
            const prevSubmits = harness.getSubmits()
            const stepContext = `seed=${seed} seq=${seq} step=${step} empty=${emptyContract} state=${prevFlow.state}`

            if (prevFlow.state === 'review' || prevFlow.state === 'cancelled') {
              await harness.service.reconcile()
              expect(harness.getSubmits(), `${stepContext} terminal state re-submitted`).toBe(prevSubmits)
              continue
            }

            if (prevFlow.state === 'waiting_environment') {
              await harness.syncClockBeforeFlowTransition()
              await harness.service.supplyEnvironment(started.id, { env: { READY: '1' } })
            } else if (prevFlow.state === 'paused') {
              if (rng.bool(0.3)) {
                await harness.service.control(started.id, 'cancel')
              } else {
                await harness.syncClockBeforeFlowTransition()
                await harness.service.control(started.id, 'resume')
              }
            } else {
              if (rng.bool(0.1)) {
                await harness.service.control(started.id, 'cancel')
              } else if (emptyContract) {
                harness.setPlannedOutcome({ kind: 'no-executable' })
                await harness.completeTurn('completed')
                await harness.service.reconcile()
                sawEmptyCheckReject = true
              } else {
                const mode = rng.pick(['pass-all', 'pass-with-baseline-and-optional', 'fail-required', 'fail-env', 'throw'] as const)
                if (mode === 'throw') {
                  harness.setPlannedOutcome({ kind: 'throw', message: 'project-config-untrusted' })
                  sawThrowReject = true
                } else if (mode === 'fail-required') {
                  harness.setPlannedOutcome({
                    kind: 'fail',
                    failureKind: rng.pick(['compile', 'test'] as const),
                    results: [
                      makeFailResult('pnpm test', true, 'test', `req-fail-${step}`),
                      makePassResult('pnpm lint', false)
                    ]
                  })
                  sawRequiredFailReject = true
                } else if (mode === 'fail-env') {
                  harness.setPlannedOutcome({
                    kind: 'fail',
                    failureKind: 'environment',
                    results: [makeFailResult('pnpm test', true, 'environment', `env-fail-${step}`)]
                  })
                } else if (mode === 'pass-with-baseline-and-optional') {
                  harness.setPlannedOutcome({
                    kind: 'pass',
                    metricScore: null,
                    results: [
                      makePassResult('pnpm test', true),
                      makeFailResult('pnpm lint', false, 'test', `opt-${step}`),
                      makeFailResult('pnpm baseline-suite', true, 'test', baselineSig)
                    ]
                  })
                  sawBaselinePassReview = true
                } else {
                  harness.setPlannedOutcome({
                    kind: 'pass',
                    metricScore: null,
                    results: [
                      makePassResult('pnpm test', true),
                      makePassResult('pnpm lint', false)
                    ]
                  })
                }

                await harness.completeTurn('completed')
                await harness.service.reconcile()
              }
            }

            const afterFlow = store.get(started.id)
            if (emptyContract) {
              expect(afterFlow.state, `${stepContext} empty-check contract entered review`).not.toBe('review')
              expect(harness.getSubmits(), `${stepContext} empty-check contract submitted`).toBe(0)
            }
            assertGateSoundness(afterFlow, contract, harness.getSubmits(), harness.getAuthorizingCheckOnSubmit(), stepContext)
          }
        } finally {
          harness.service.close()
          store.remove(taskId)
        }
      }

      expect(sawEmptyCheckReject).toBe(true)
      expect(sawThrowReject).toBe(true)
      expect(sawRequiredFailReject).toBe(true)
      expect(sawBaselinePassReview).toBe(true)
    })
  }, 30_000)
})
