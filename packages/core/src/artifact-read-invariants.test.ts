import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CheckSpec, Task } from '@conclave/protocol'
import { CommandCheckProvider } from './command-check'
import { checkTrust, type CheckRoot } from './contract-trust'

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

async function runWithSeed(seed: number, label: string, body: (rng: Prng) => Promise<void> | void): Promise<void> {
  try {
    await body(createPrng(seed))
  } catch (error) {
    console.error(`[contract-trust-invariants] ${label} failed (seed=${seed})`)
    throw error
  }
}

type ScriptKind = 'mjs' | 'sh' | 'py' | 'ts' | 'quoted-sh' | 'exec-noext'
type TamperOp = 'insert' | 'delete' | 'replace' | 'remove-file'

type GeneratedTarget = {
  repo: string
  relativePath: string
  fullPath: string
  originalContent: string
  executable: boolean
}

type GeneratedWorkspace = {
  checks: CheckSpec[]
  rootOf: (repo: string) => CheckRoot
  task: Task
  trustedTargets: GeneratedTarget[]
  unrelatedFiles: Array<{ fullPath: string; content: string }>
}

const MUTATION_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-:# '

function mutateSingleChar(content: string, op: Exclude<TamperOp, 'remove-file'>, rng: Prng): string {
  if (op === 'insert' || content.length === 0) {
    const pos = rng.int(0, content.length)
    const ch = MUTATION_CHARS[rng.int(0, MUTATION_CHARS.length - 1)]!
    return `${content.slice(0, pos)}${ch}${content.slice(pos)}`
  }
  if (op === 'delete') {
    if (content.length === 1) return ''
    const pos = rng.int(0, content.length - 1)
    return `${content.slice(0, pos)}${content.slice(pos + 1)}`
  }
  const pos = rng.int(0, content.length - 1)
  const current = content[pos]!
  let replacement = MUTATION_CHARS[rng.int(0, MUTATION_CHARS.length - 1)]!
  if (replacement === current) {
    replacement = current === 'X' ? 'Y' : 'X'
  }
  return `${content.slice(0, pos)}${replacement}${content.slice(pos + 1)}`
}

function buildWorkspace(baseDir: string, caseIndex: number, rng: Prng): GeneratedWorkspace {
  const caseDir = path.join(baseDir, `case-${caseIndex}`)
  const repoCount = rng.bool(0.35) ? 2 : 1
  const checks: CheckSpec[] = []
  const roots = new Map<string, CheckRoot>()
  const taskRepos: Task['repos'] = []
  const trustedTargets: GeneratedTarget[] = []
  const unrelatedFiles: Array<{ fullPath: string; content: string }> = []

  for (let r = 0; r < repoCount; r++) {
    const repoDir = path.join(caseDir, `repo-${r}`)
    const separateWorktree = rng.bool(0.45)
    const worktreeDir = separateWorktree ? path.join(caseDir, `wt-${r}`) : repoDir
    mkdirSync(path.join(repoDir, '.conclave'), { recursive: true })
    mkdirSync(worktreeDir, { recursive: true })

    roots.set(repoDir, { root: worktreeDir, repo: repoDir })
    taskRepos.push({
      path: repoDir,
      worktreePath: worktreeDir,
      branch: `task/check-${caseIndex}-${r}`,
      startRef: null,
      start: null
    })

    const projectConfigContent = JSON.stringify({
      check: `pnpm run check_${caseIndex}_${r}`,
      seed: caseIndex
    }, null, 2)
    const repoProjectConfigPath = path.join(repoDir, '.conclave', 'project.json')
    writeFileSync(repoProjectConfigPath, projectConfigContent, { mode: 0o644 })
    const worktreeHasOwnConfig = separateWorktree && rng.bool(0.5)
    if (worktreeHasOwnConfig) {
      const wtProjectConfigPath = path.join(worktreeDir, '.conclave', 'project.json')
      const wtConfigContent = JSON.stringify({
        check: `pnpm run check_${caseIndex}_${r}`,
        seed: caseIndex,
        worktreeOverride: true
      }, null, 2)
      mkdirSync(path.join(worktreeDir, '.conclave'), { recursive: true })
      writeFileSync(wtProjectConfigPath, wtConfigContent, { mode: 0o644 })
      trustedTargets.push({
        repo: repoDir,
        relativePath: '.conclave/project.json',
        fullPath: wtProjectConfigPath,
        originalContent: wtConfigContent,
        executable: false
      })
    } else {
      trustedTargets.push({
        repo: repoDir,
        relativePath: '.conclave/project.json',
        fullPath: repoProjectConfigPath,
        originalContent: projectConfigContent,
        executable: false
      })
    }

    const pkgScripts: Record<string, string> = {
      test: `node -e "process.exit(0)"`,
      [`check_${caseIndex}_${r}`]: `echo ok-${caseIndex}-${r}`
    }
    const scriptCount = rng.int(1, 3)

    for (let s = 0; s < scriptCount; s++) {
      const kind = rng.pick<ScriptKind>(['mjs', 'sh', 'py', 'ts', 'quoted-sh', 'exec-noext'])
      let relPath: string
      let command: string
      let content: string
      let executable = false

      if (kind === 'mjs') {
        relPath = `scripts/check_${r}_${s}.mjs`
        content = `// case ${caseIndex}\nconsole.log("METRIC_SCORE=${rng.int(1, 100)}")\n`
        command = `node ${relPath} --strict`
      } else if (kind === 'sh') {
        relPath = `bin/verify-${r}-${s}.sh`
        content = `#!/usr/bin/env bash\necho "ok-${caseIndex}-${r}-${s}"\n`
        command = `bash ./${relPath} --report RESULT.md`
      } else if (kind === 'py') {
        relPath = `tools/eval_${r}_${s}.py`
        content = `print("pass ${caseIndex}-${r}-${s}")\n`
        command = `python3 ${relPath}`
      } else if (kind === 'ts') {
        relPath = `checks/run-${r}-${s}.ts`
        content = `export const score = ${rng.int(1, 100)}\nconsole.log(score)\n`
        command = `node --import tsx ${relPath}`
      } else if (kind === 'quoted-sh') {
        relPath = `scripts/check space ${r}_${s}.sh`
        content = `#!/bin/sh\necho "quoted ${caseIndex}"\n`
        command = `sh "${relPath}"`
      } else {
        relPath = `tools/runner_${r}_${s}`
        content = `#!/bin/sh\necho "exec ${caseIndex}"\n`
        command = `./${relPath}`
        executable = true
      }

      const fullPath = path.join(worktreeDir, relPath)
      mkdirSync(path.dirname(fullPath), { recursive: true })
      writeFileSync(fullPath, content, { mode: executable ? 0o755 : 0o644 })
      if (executable) chmodSync(fullPath, 0o755)

      pkgScripts[`script_${s}`] = command
      trustedTargets.push({
        repo: repoDir,
        relativePath: relPath,
        fullPath,
        originalContent: content,
        executable
      })

      checks.push(CheckSpec.parse({
        repo: repoDir,
        command,
        required: rng.bool(0.8)
      }))
    }

    if (rng.bool(0.5)) {
      checks.push(CheckSpec.parse({
        repo: repoDir,
        command: `pnpm run script_0 && test -f RESULT.md`,
        required: true
      }))
    }

    const pkgPath = path.join(worktreeDir, 'package.json')
    const pkgContent = JSON.stringify({
      name: `repo-${caseIndex}-${r}`,
      version: '1.0.0',
      scripts: pkgScripts
    }, null, 2)
    writeFileSync(pkgPath, pkgContent, { mode: 0o644 })
    trustedTargets.push({
      repo: repoDir,
      relativePath: 'package.json',
      fullPath: pkgPath,
      originalContent: pkgContent,
      executable: false
    })

    const resultPath = path.join(worktreeDir, 'RESULT.md')
    const resultContent = `# Result ${caseIndex}-${r}\nscore=${rng.int(1, 100)}\n`
    writeFileSync(resultPath, resultContent, { mode: 0o644 })
    unrelatedFiles.push({ fullPath: resultPath, content: resultContent })

    const unusedSourcePath = path.join(worktreeDir, 'src', `unused_${r}.ts`)
    const unusedSourceContent = `export const unusedValue = ${rng.int(1, 9999)}\n`
    mkdirSync(path.dirname(unusedSourcePath), { recursive: true })
    writeFileSync(unusedSourcePath, unusedSourceContent, { mode: 0o644 })
    unrelatedFiles.push({ fullPath: unusedSourcePath, content: unusedSourceContent })
  }

  const task = Task.parse({
    id: `task-${caseIndex}`,
    title: `Trust invariant ${caseIndex}`,
    details: '',
    status: 'running',
    repos: taskRepos,
    dependsOn: [],
    agent: 'claude',
    createdAt: 1_700_000_000_000 + caseIndex,
    updatedAt: 1_700_000_000_000 + caseIndex
  })

  return {
    checks,
    rootOf: (repo: string) => roots.get(repo) ?? { root: repo, repo },
    task,
    trustedTargets,
    unrelatedFiles
  }
}

describe('checkTrust invariants', () => {
  const CASE_COUNT = 240
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'conclave-trust-inv-'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('round-trip stability: repeating trust computation on untouched workspaces yields identical hashes and file lists', async () => {
    const seed = 0x4d5e6f71
    await runWithSeed(seed, 'round-trip-stability', (rng) => {
      for (let i = 0; i < CASE_COUNT; i++) {
        const ws = buildWorkspace(tempRoot, i, rng)
        const first = checkTrust(ws.checks, ws.rootOf)
        const second = checkTrust(ws.checks, ws.rootOf)
        const third = checkTrust([...ws.checks], ws.rootOf)
        const context = `seed=${seed} case=${i}`

        expect(first.hash, context).toMatch(/^[0-9a-f]{64}$/)
        expect(second.hash, context).toBe(first.hash)
        expect(third.hash, context).toBe(first.hash)
        expect(second.files, context).toEqual(first.files)

        for (const target of ws.trustedTargets) {
          expect(first.files, `${context} missing ${target.relativePath}`).toContain(target.relativePath)
        }
        expect(first.files, `${context} missing .conclave/project.json`).toContain('.conclave/project.json')
      }
    })
  })

  it('100% tamper detection & unrelated-file preservation across single-char edits, deletions, and artifact mutations', async () => {
    const seed = 0x5e6f7182
    await runWithSeed(seed, 'tamper-detection', async (rng) => {
      const ops: readonly TamperOp[] = ['insert', 'delete', 'replace', 'remove-file']
      let ranCommands = 0
      const fakeTerminals: ConstructorParameters<typeof CommandCheckProvider>[0] = {
        run: async (_conversationId, cwd, command) => {
          ranCommands += 1
          return {
            id: `term-${ranCommands}`,
            sessionId: `sess-${ranCommands}`,
            cwd,
            title: command,
            createdAt: 0,
            conversationId: 'conv-1',
            command
          }
        },
        waitForExit: async () => 0,
        read: async (_conversationId, id) => ({
          id,
          command: id,
          output: 'ok',
          truncated: false,
          running: false,
          exitCode: 0
        }),
        kill: async () => {}
      }
      const provider = new CommandCheckProvider(fakeTerminals)

      for (let i = 0; i < CASE_COUNT; i++) {
        const ws = buildWorkspace(tempRoot, i, rng)
        const baseline = checkTrust(ws.checks, ws.rootOf)
        const context = `seed=${seed} case=${i}`

        // Mutating unrelated files (RESULT.md, unused source files) must preserve trust.
        for (const unrelated of ws.unrelatedFiles) {
          writeFileSync(unrelated.fullPath, `${unrelated.content}\n// unrelated edit ${i}\n`, { mode: 0o644 })
        }
        const afterUnrelated = checkTrust(ws.checks, ws.rootOf)
        expect(afterUnrelated.hash, `${context} unrelated mutation altered hash`).toBe(baseline.hash)
        expect(afterUnrelated.files, `${context} unrelated mutation altered files`).toEqual(baseline.files)

        const runsBefore = ranCommands
        const passResults = await provider.run(ws.task, 'conv-1', ws.checks, baseline.hash)
        expect(passResults.every((result) => result.status === 'pass'), `${context} clean check blocked`).toBe(true)
        expect(ranCommands, `${context} clean check did not run`).toBe(runsBefore + ws.checks.length)

        // Mutating 1 character or deleting ANY referenced script or package.json must invalidate trust.
        for (let t = 0; t < ws.trustedTargets.length; t++) {
          const target = ws.trustedTargets[t]!
          const op = ops[(i + t) % ops.length]!
          const tamperContext = `${context} target=${target.relativePath} op=${op}`

          if (op === 'remove-file') {
            rmSync(target.fullPath)
          } else {
            const mutated = mutateSingleChar(target.originalContent, op, rng)
            writeFileSync(target.fullPath, mutated, { mode: target.executable ? 0o755 : 0o644 })
            if (target.executable) chmodSync(target.fullPath, 0o755)
          }

          const tampered = checkTrust(ws.checks, ws.rootOf)
          expect(tampered.hash, `${tamperContext} failed to invalidate trust hash`).not.toBe(baseline.hash)

          const runsAtTamper = ranCommands
          const blockedResults = await provider.run(ws.task, 'conv-1', ws.checks, baseline.hash)
          expect(blockedResults.length, tamperContext).toBe(ws.checks.length)
          expect(blockedResults.every((result) => result.status === 'blocked'), tamperContext).toBe(true)
          expect(ranCommands, `${tamperContext} ran commands despite tamper`).toBe(runsAtTamper)

          // Restore target so subsequent targets in this case are tested independently.
          writeFileSync(target.fullPath, target.originalContent, { mode: target.executable ? 0o755 : 0o644 })
          if (target.executable) chmodSync(target.fullPath, 0o755)
          expect(checkTrust(ws.checks, ws.rootOf).hash, `${tamperContext} restore mismatch`).toBe(baseline.hash)
        }
      }
    })
  })
})
