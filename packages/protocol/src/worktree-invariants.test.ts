import { describe, expect, it } from 'vitest'
import { checkCleanWorktree, ManagedWorktree, TASK_STATUSES, type TaskStatus } from './index'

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

function runWithSeed(seed: number, label: string, body: (rng: Prng) => void): void {
  try {
    body(createPrng(seed))
  } catch (error) {
    console.error(`[worktree-invariants] ${label} failed (seed=${seed})`)
    throw error
  }
}

function randomWorktreeCase(rng: Prng, index: number): {
  worktree: ManagedWorktree
  task: { status: TaskStatus } | null
  modifiedCount: number
  untrackedCount: number
  hasUnmergedUniqueCommit: boolean
} {
  const detached = rng.bool(0.4)
  const planning = rng.bool(0.3)
  const modifiedCount = rng.bool(0.4) ? rng.int(1, 10) : 0
  const untrackedCount = rng.bool(0.35) ? rng.int(1, 10) : 0
  const unreadable = rng.bool(0.1)
  const changes = unreadable ? null : modifiedCount + untrackedCount
  const unmerged = rng.bool(0.45) ? { count: rng.int(1, 12), into: 'origin/main' } : null
  // Commits not held by any branch or ref (e.g. detached HEAD with unique commits)
  const alone = detached && unmerged !== null ? rng.bool(0.75) : rng.bool(0.3)
  const conversationMode = rng.pick(['absent', 'null', 'open'] as const)
  const taskStatus = rng.bool(0.25) ? null : rng.pick(TASK_STATUSES)

  const worktree = ManagedWorktree.parse({
    path: `/tmp/worktrees/wt-${index}`,
    repo: rng.bool(0.9) ? '/tmp/repo' : null,
    branch: detached ? null : `task/branch-${index}`,
    taskId: taskStatus ? `task-${index}` : null,
    ...(conversationMode === 'absent'
      ? {}
      : { conversationId: conversationMode === 'null' ? null : `conv-${index}` }),
    planning,
    changes,
    unmerged,
    alone,
    inUse: rng.bool(0.3),
    locked: rng.bool(0.2),
    touchedAt: 1_700_000_000_000 + index,
    size: rng.bool(0.5) ? rng.int(0, 100_000) : null
  })

  return {
    worktree,
    task: taskStatus ? { status: taskStatus } : null,
    modifiedCount,
    untrackedCount,
    hasUnmergedUniqueCommit: alone
  }
}

describe('checkCleanWorktree invariants', () => {
  const CASE_COUNT = 300

  it('zero-data-loss safety: never cleans inUse, dirty, unreadable, locked, active, open-chat, or unique-commit worktrees', () => {
    const seed = 0x1a2b3c4d
    runWithSeed(seed, 'zero-data-loss-safety', (rng) => {
      for (let i = 0; i < CASE_COUNT; i++) {
        const { worktree, task, modifiedCount, untrackedCount, hasUnmergedUniqueCommit } = randomWorktreeCase(rng, i)
        const verdict = checkCleanWorktree(worktree, task)
        const context = `seed=${seed} case=${i} verdict=${String(verdict)} worktree=${JSON.stringify(worktree)} task=${JSON.stringify(task)}`

        if (worktree.inUse) {
          expect(verdict, context).not.toBeNull()
        }
        if (modifiedCount > 0 || untrackedCount > 0 || worktree.changes === null || worktree.changes > 0) {
          expect(verdict, context).not.toBeNull()
        }
        if (hasUnmergedUniqueCommit || worktree.alone) {
          expect(verdict, context).not.toBeNull()
        }
        if (worktree.locked || Boolean(worktree.conversationId)) {
          expect(verdict, context).not.toBeNull()
        }
        if (task && task.status !== 'done' && task.status !== 'abandoned') {
          expect(verdict, context).not.toBeNull()
        }

        const expectedCleanable =
          (!task || task.status === 'done' || task.status === 'abandoned')
          && !worktree.conversationId
          && !worktree.inUse
          && !worktree.locked
          && worktree.changes === 0
          && !worktree.alone

        expect(verdict === null, context).toBe(expectedCleanable)
      }
    })
  })

  it('determinism: repeated evaluation on identical state returns identical verdict without mutation', () => {
    const seed = 0x2b3c4d5e
    runWithSeed(seed, 'determinism', (rng) => {
      for (let i = 0; i < CASE_COUNT; i++) {
        const { worktree, task } = randomWorktreeCase(rng, i)
        const clonedWorktree: ManagedWorktree = {
          ...worktree,
          unmerged: worktree.unmerged ? { ...worktree.unmerged } : null
        }
        const clonedTask = task ? { ...task } : null

        const first = checkCleanWorktree(worktree, task)
        const second = checkCleanWorktree(clonedWorktree, clonedTask)
        const context = `seed=${seed} case=${i}`

        expect(second, context).toBe(first)
        expect(worktree, context).toEqual(clonedWorktree)
        expect(task, context).toEqual(clonedTask)
      }
    })
  })

  it('two-edit litmus boundary: flipping dirty or unmerged-unique-commit on any cleanable worktree blocks cleaning', () => {
    const seed = 0x3c4d5e6f
    runWithSeed(seed, 'two-edit-litmus', (rng) => {
      for (let i = 0; i < CASE_COUNT; i++) {
        const detached = rng.bool(0.35)
        const terminalStatus = rng.pick([null, 'done', 'abandoned'] as const)
        const task = terminalStatus ? { status: terminalStatus } : null
        const clean = ManagedWorktree.parse({
          path: `/tmp/worktrees/clean-${i}`,
          repo: '/tmp/repo',
          branch: detached ? null : `task/done-${i}`,
          taskId: task ? `task-${i}` : null,
          ...(rng.bool(0.5) ? { conversationId: null } : {}),
          planning: rng.bool(0.5),
          changes: 0,
          unmerged: !detached && rng.bool(0.5) ? { count: rng.int(1, 5), into: 'origin/main' } : null,
          alone: false,
          inUse: false,
          locked: false,
          touchedAt: 1_700_000_000_000 + i,
          size: rng.bool(0.5) ? rng.int(0, 50_000) : null
        })

        const baseContext = `seed=${seed} case=${i}`
        expect(checkCleanWorktree(clean, task), baseContext).toBeNull()

        const dirty = { ...clean, changes: rng.int(1, 25) }
        expect(checkCleanWorktree(dirty, task), `${baseContext} dirty`).toBe('worktree-dirty')

        const unreadable = { ...clean, changes: null }
        expect(checkCleanWorktree(unreadable, task), `${baseContext} unreadable`).toBe('worktree-unreadable')

        const unmergedUnique = {
          ...clean,
          branch: null,
          unmerged: { count: rng.int(1, 8), into: 'origin/main' },
          alone: true
        }
        expect(checkCleanWorktree(unmergedUnique, task), `${baseContext} alone`).toBe('worktree-alone')

        expect(checkCleanWorktree({ ...clean, inUse: true }, task), `${baseContext} inUse`).toBe('worktree-in-use')
        expect(checkCleanWorktree({ ...clean, locked: true }, task), `${baseContext} locked`).toBe('worktree-locked')
        expect(checkCleanWorktree({ ...clean, conversationId: `conv-${i}` }, task), `${baseContext} conv`).toBe('conversation-open')

        const activeStatus = rng.pick(['pending', 'running', 'review'] as const)
        expect(checkCleanWorktree(clean, { status: activeStatus }), `${baseContext} active`).toBe('task-active')
      }
    })
  })
})
