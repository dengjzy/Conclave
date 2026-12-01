import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_KINDS, type Conversation, type HiddenTestPlan, type Task } from '@conclave/protocol'
import type { ConversationService } from './conversation-service'
import { TestAuthorService } from './test-author'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const LINT_ARCH_SCRIPT = path.join(REPO_ROOT, 'scripts/lint-arch.mjs')
const SELF_TEST_POLICY_SCRIPT = path.join(REPO_ROOT, 'scripts/self-test-policy.mjs')

type LintViolation = {
  rule: string
  file: string
  line: number
  message: string
  remediation: string
}

type LintResult = {
  ok: boolean
  filesScanned: number
  violations: LintViolation[]
  rules: Record<string, { max: number; count: number; violations: LintViolation[] }>
}

type LintArchModule = {
  AGENT_KINDS: readonly string[]
  MAX_TYPE_ASSERTIONS: number
  MAX_WEB_HEX_COLORS: number
  lintArch(options?: {
    rootDir?: string
    packages?: string[] | null
    checkFeatureMap?: boolean
    maxTypeAssertions?: number
    maxWebHexColors?: number
  }): Promise<LintResult>
  formatLintReport(result: LintResult): string
}

type PolicyModule = {
  testChanges(base: string, candidate: string, root: string): Array<{ status: string; file: string; beforeText: string | null; afterText: string | null }>
  evaluateTestPolicy(entries: Array<{
    status: string
    file: string
    beforeText: string | null
    afterText: string | null
  }>): { report: unknown[]; failures: string[] }
}

const loadLintArch = async (): Promise<LintArchModule> => import(pathToFileURL(LINT_ARCH_SCRIPT).href)
const loadSelfTestPolicy = async (): Promise<PolicyModule> => import(pathToFileURL(SELF_TEST_POLICY_SCRIPT).href)

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function createSyntheticRepo(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'conclave-lint-arch-'))
  tempDirs.push(dir)
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath)
    await mkdir(path.dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content, 'utf8')
  }
  return dir
}

describe('lint-arch structural gates', () => {
  it('keeps AGENT_KINDS synchronized with @conclave/protocol', async () => {
    const mod = await loadLintArch()
    expect(mod.AGENT_KINDS).toEqual([...AGENT_KINDS])
  })

  it('1) no-cross-boundary-imports: fails on forbidden imports and passes on clean boundaries', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/core/src/pty.ts': `import pty from 'node-pty'\nexport { pty }\n`,
      'packages/protocol/src/app.ts': `import { app } from 'electron'\nexport { app }\n`,
      'packages/plugin-sdk/src/bridge.ts': `const el = require('electron')\nexport { el }\n`,
      'packages/web/src/direct.ts': `import { x } from '@conclave/core'\nexport { x }\n`,
      'packages/web/src/daemon-ref.ts': `import { y } from '@conclave/daemon'\nexport { y }\n`,
      'packages/web/src/fs-access.ts': `import fs from 'node:fs'\nexport { fs }\n`
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const boundary = failResult.rules['no-cross-boundary-imports']!
    expect(boundary.violations).toHaveLength(6)
    expect(boundary.violations[0]).toMatchObject({ file: 'packages/core/src/pty.ts', line: 1 })
    expect(boundary.violations[0]!.remediation).toContain('packages/daemon')
    expect(boundary.violations[1]!.remediation).toContain('Electron')
    expect(boundary.violations[3]!.remediation).toContain('rpcSchemas')

    const clean = await createSyntheticRepo({
      'packages/daemon/src/pty.ts': `import pty from 'node-pty'\nexport { pty }\n`,
      'packages/core/src/fs.ts': `import fs from 'node:fs'\n// never import node-pty or electron here\nexport { fs }\n`,
      'packages/web/src/client.ts': `import { PROTOCOL_VERSION } from '@conclave/protocol'\nexport { PROTOCOL_VERSION }\n`
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
    expect(passResult.violations).toEqual([])
  })

  it('2) no-generic-filenames: fails on utils/helpers files and allows utility-panel*', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/core/src/utils.ts': 'export const a = 1\n',
      'packages/core/src/sub/chat-helpers.ts': 'export const b = 2\n',
      'packages/web/src/helper.tsx': 'export const c = 3\n'
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const violations = failResult.rules['no-generic-filenames']!.violations
    expect(violations).toHaveLength(3)
    expect(violations[0]).toMatchObject({ file: 'packages/core/src/sub/chat-helpers.ts', line: 1 })
    expect(violations[0]!.remediation).toContain('domain concept')

    const clean = await createSyntheticRepo({
      'packages/web/src/utility-panel-order.ts': 'export const order = []\n',
      'packages/core/src/usage-events.ts': 'export const ok = true\n'
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
  })

  it('3) no-raw-rpc-method-index: fails outside protocol/src and allows protocol/src + rpcSchemas', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/core/src/caller.ts': `const s = rpcMethods['tasks.list']\nexport { s }\n`,
      'packages/daemon/src/caller.ts': `const d = daemonMethods['info']\nexport { d }\n`
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const violations = failResult.rules['no-raw-rpc-method-index']!.violations
    expect(violations).toHaveLength(2)
    expect(violations[0]).toMatchObject({ file: 'packages/core/src/caller.ts', line: 1 })
    expect(violations[0]!.remediation).toContain('rpcSchemas')
    expect(violations[1]!.remediation).toContain('daemonSchemas')

    const clean = await createSyntheticRepo({
      'packages/protocol/src/rpc.ts': `const s = rpcMethods['tasks.list']\nexport { s }\n`,
      'packages/core/src/caller.ts': `const s = rpcSchemas['tasks.list']\nexport { s }\n`
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
  })

  it('4) no-agent-id-branching: forbids every AGENT_KINDS ID outside agents/ and allows auto/all + adapters', async () => {
    const mod = await loadLintArch()
    const badLines = AGENT_KINDS.map((id, idx) => `export const c${idx} = (agent: string) => agent === '${id}'`)
    const dirty = await createSyntheticRepo({
      'packages/core/src/branch.ts': badLines.join('\n') + '\n',
      'packages/web/src/View.tsx': `export const f = (task: { agent: string }) => 'codex' !== task.agent\n`
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const violations = failResult.rules['no-agent-id-branching']!.violations
    expect(violations).toHaveLength(AGENT_KINDS.length + 1)
    expect(violations[0]).toMatchObject({ file: 'packages/core/src/branch.ts', line: 1 })
    expect(violations[0]!.remediation).toContain('agentDescriptor')
    expect(violations[0]!.remediation).toContain('adapterOf')

    const clean = await createSyntheticRepo({
      'packages/core/src/filter.ts': [
        `export const isAuto = (agent: string) => agent === 'auto'`,
        `export const isAll = (agent: string) => agent === 'all'`,
        `export const isCursorOrigin = (origin: string) => origin === 'cursor'`
      ].join('\n') + '\n',
      'packages/core/src/agents/claude/claude-adapter.ts': `export const check = (agent: string) => agent === 'claude'\n`
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
  })

  it('5) no-shell-spawn: fails on shell:true and child_process exec/execSync without false-positives on db.exec/RegExp.exec', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/core/src/bad-shell.ts': `import { spawn } from 'node:child_process'\nspawn('ls', [], { shell: true })\n`,
      'packages/daemon/src/bad-exec.ts': `import { exec } from 'node:child_process'\nexec('ls')\n`,
      'packages/core/src/bad-sync.ts': `import { execSync } from 'child_process'\nexecSync('ls')\n`,
      'packages/core/src/bad-ns.ts': `import * as cp from 'node:child_process'\ncp.exec('ls')\n`
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const violations = failResult.rules['no-shell-spawn']!.violations
    expect(violations).toHaveLength(4)
    expect(violations.find((v) => v.file === 'packages/daemon/src/bad-exec.ts')).toMatchObject({
      file: 'packages/daemon/src/bad-exec.ts',
      line: 2
    })
    expect(violations[0]!.remediation).toContain('execFile')

    const clean = await createSyntheticRepo({
      'packages/core/src/safe.ts': [
        `import { execFile } from 'node:child_process'`,
        `import { DatabaseSync } from 'node:sqlite'`,
        `export function run(db: DatabaseSync, text: string) {`,
        `  db.exec('PRAGMA journal_mode = WAL')`,
        `  return /ok/.exec(text) ?? execFile('git', ['status'])`,
        `}`
      ].join('\n') + '\n'
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
  })

  it('6) no-banner-comments: fails on ASCII dividers and numbered steps while keeping why comments', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/core/src/banner.ts': [
        '// ----------------',
        '// ================',
        '// 1. Setup step',
        '// 2. 初始化阶段',
        'export const x = 1'
      ].join('\n') + '\n'
    })
    const failResult = await mod.lintArch({ rootDir: dirty, maxTypeAssertions: 0, maxWebHexColors: 0 })
    const violations = failResult.rules['no-banner-comments']!.violations
    expect(violations).toHaveLength(4)
    expect(violations[0]).toMatchObject({ file: 'packages/core/src/banner.ts', line: 1 })
    expect(violations[0]!.remediation).toContain('why')

    const clean = await createSyntheticRepo({
      'packages/core/src/clean.ts': [
        '// Debounce prevents duplicate requests during rapid typing.',
        'export const x = 1'
      ].join('\n') + '\n'
    })
    const passResult = await mod.lintArch({ rootDir: clean, maxTypeAssertions: 0, maxWebHexColors: 0 })
    expect(passResult.ok).toBe(true)
  })

  it('7) ratchet-type-assertions: enforces MAX_TYPE_ASSERTIONS ceiling and ignores as const, imports, and comments', async () => {
    const mod = await loadLintArch()
    const overCeilingLines = Array.from({ length: mod.MAX_TYPE_ASSERTIONS + 1 }, (_, i) => `export const v${i} = (x as Foo)`).join('\n')
    const dirty = await createSyntheticRepo({
      'packages/core/src/casts.ts': overCeilingLines + '\n'
    })
    const failResult = await mod.lintArch({ rootDir: dirty })
    const rule = failResult.rules['ratchet-type-assertions']!
    expect(rule.count).toBe(mod.MAX_TYPE_ASSERTIONS + 1)
    expect(rule.violations[0]).toMatchObject({ file: 'packages/core/src/casts.ts', line: 1 })
    expect(rule.violations[0]!.remediation).toContain('zod')

    const clean = await createSyntheticRepo({
      'packages/core/src/ok.ts': [
        `import { Foo as Bar } from './foo'`,
        `export { Bar as Baz }`,
        `// treated as Record in comments`,
        `export const tuple = ['a', 'b'] as const`,
        `export const v = (x as Foo)`
      ].join('\n') + '\n'
    })
    const passResult = await mod.lintArch({ rootDir: clean })
    expect(passResult.ok).toBe(true)
    expect(passResult.rules['ratchet-type-assertions']!.count).toBe(1)
  })

  it('8) ratchet-hardcoded-colors: enforces MAX_WEB_HEX_COLORS outside styles.css with styles.css :root and TOKENS.md hint', async () => {
    const mod = await loadLintArch()
    const overHexLines = Array.from({ length: mod.MAX_WEB_HEX_COLORS + 1 }, (_, i) => `export const c${i} = '#123456'`).join('\n')
    const dirty = await createSyntheticRepo({
      'packages/web/src/Colors.tsx': overHexLines + '\n'
    })
    const failResult = await mod.lintArch({ rootDir: dirty })
    const rule = failResult.rules['ratchet-hardcoded-colors']!
    expect(rule.count).toBe(mod.MAX_WEB_HEX_COLORS + 1)
    expect(rule.violations[0]).toMatchObject({ file: 'packages/web/src/Colors.tsx', line: 1 })
    expect(rule.violations[0]!.remediation).toContain('styles.css')
    expect(rule.violations[0]!.remediation).toContain('TOKENS.md')

    const clean = await createSyntheticRepo({
      'packages/web/src/styles.css': ':root { --accent: #0284c7; --bg: #ffffff; }\n',
      'packages/web/src/App.tsx': `export const color = 'var(--accent)'\n`
    })
    const passResult = await mod.lintArch({ rootDir: clean })
    expect(passResult.ok).toBe(true)
    expect(passResult.rules['ratchet-hardcoded-colors']!.count).toBe(0)
  })

  it('passes all architectural rules across non-web workspace packages and CLI invocation', async () => {
    const mod = await loadLintArch()
    const result = await mod.lintArch({
      rootDir: REPO_ROOT,
      packages: ['core', 'daemon', 'protocol', 'plugin-sdk', 'dsh-runtime']
    })
    expect(result.ok, mod.formatLintReport(result)).toBe(true)
    expect(result.violations).toEqual([])

    const stdout = execFileSync(
      process.execPath,
      [LINT_ARCH_SCRIPT, '--packages', 'core,daemon,protocol,plugin-sdk,dsh-runtime', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    )
    const parsed: unknown = JSON.parse(stdout)
    expect(parsed).toMatchObject({ ok: true, violations: [] })
  })

  it('passes all non-banner rules on web and keeps ratchets within locked ceilings', async () => {
    const mod = await loadLintArch()
    const full = await mod.lintArch({ rootDir: REPO_ROOT })
    expect(full.rules['no-cross-boundary-imports']!.violations).toEqual([])
    expect(full.rules['no-generic-filenames']!.violations).toEqual([])
    expect(full.rules['no-raw-rpc-method-index']!.violations).toEqual([])
    expect(full.rules['no-agent-id-branching']!.violations).toEqual([])
    expect(full.rules['no-shell-spawn']!.violations).toEqual([])
    expect(full.rules['ratchet-type-assertions']!.violations).toEqual([])
    expect(full.rules['ratchet-hardcoded-colors']!.violations).toEqual([])
    expect(full.rules['feature-map-sync']!.violations).toEqual([])
  })

  it('9) feature-map-sync: rejects missing active features, stale paths/cards, and retired smoke requirements', async () => {
    const mod = await loadLintArch()
    const dirty = await createSyntheticRepo({
      'packages/protocol/src/rpc.ts': `export const CORE_FEATURES = ['flows', 'new-capability', 'legacy-retired'] as const\n`,
      'packages/core/src/rpc-handlers.ts': `'system.hello': () => ({ features: CORE_FEATURES.filter((feature) => !['legacy-retired'].includes(feature)) })\n`,
      'scripts/self-smoke.mjs': `const REQUIRED_FEATURES = ['flows', 'legacy-retired']\n`,
      '.agents/skills/verify-conclave/features/01-flows.md': '# Flows\n',
      '.agents/skills/verify-conclave/features/README.md': [
        '# Feature Map',
        '- [01-flows.md](01-flows.md)',
        '- [missing-card.md](missing-card.md)',
        '- Dead file: `packages/core/src/deleted-service.ts`',
        '<!-- feature-map:active-features:start -->',
        '- `flows`, `legacy-retired`',
        '<!-- feature-map:active-features:end -->'
      ].join('\n')
    })
    const failResult = await mod.lintArch({ rootDir: dirty, checkFeatureMap: true, packages: [] })
    const syncViolations = failResult.rules['feature-map-sync']!.violations
    expect(syncViolations.map((v) => v.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('missing-card.md'),
        expect.stringContaining('packages/core/src/deleted-service.ts'),
        expect.stringContaining("'new-capability' is missing from Feature Map"),
        expect.stringContaining("'legacy-retired' in Feature Map is disabled or absent"),
        expect.stringContaining("REQUIRED_FEATURES entry 'legacy-retired' is not active")
      ])
    )

    const clean = await createSyntheticRepo({
      'packages/protocol/src/rpc.ts': `export const CORE_FEATURES = ['flows', 'new-capability', 'legacy-retired'] as const\n`,
      'packages/core/src/rpc-handlers.ts': `'system.hello': () => ({ features: CORE_FEATURES.filter((feature) => !['legacy-retired'].includes(feature)) })\n`,
      'packages/core/src/flow-service.ts': 'export const ok = true\n',
      'scripts/self-smoke.mjs': `const REQUIRED_FEATURES = ['flows', 'new-capability']\n`,
      '.agents/skills/verify-conclave/features/01-flows.md': '# Flows\n',
      '.agents/skills/verify-conclave/features/README.md': [
        '# Feature Map',
        '- [01-flows.md](01-flows.md)',
        '- Active file: `packages/core/src/flow-service.ts`',
        '<!-- feature-map:active-features:start -->',
        '- `flows`, `new-capability`',
        '<!-- feature-map:active-features:end -->'
      ].join('\n')
    })
    const passResult = await mod.lintArch({ rootDir: clean, checkFeatureMap: true, packages: [] })
    expect(passResult.ok, mod.formatLintReport(passResult)).toBe(true)
    expect(passResult.rules['feature-map-sync']!.violations).toEqual([])
  })
})

describe('platform test harness gates', () => {
  it('self-test-policy rejects newly added assertionless tests and increased internal relative vi.mock', async () => {
    const { evaluateTestPolicy } = await loadSelfTestPolicy()

    const noAssert = evaluateTestPolicy([{
      status: 'A',
      file: 'packages/core/src/new.test.ts',
      beforeText: null,
      afterText: `import { it } from 'vitest'\nit('does nothing', () => { const x = 1; // expect(x).toBe(1)\n })\n`
    }])
    expect(noAssert.failures.some((msg) => msg.includes('zero expect/assert calls'))).toBe(true)

    const relMockCall = ['vi.', 'mock', "('./internal', () => ({}))"].join('')
    const increasedMock = evaluateTestPolicy([{
      status: 'M',
      file: 'packages/core/src/existing.test.ts',
      beforeText: `import { expect, it } from 'vitest'\nit('ok', () => { expect(1).toBe(1) })\n`,
      afterText: `import { expect, it, vi } from 'vitest'\n${relMockCall}\nit('ok', () => { expect(1).toBe(1) })\n`
    }])
    expect(increasedMock.failures.some((msg) => msg.includes('relative vi.mock'))).toBe(true)

    const cleanEdit = evaluateTestPolicy([{
      status: 'M',
      file: 'packages/core/src/existing.test.ts',
      beforeText: `import { expect, it } from 'vitest'\nit('ok', () => { expect(1).toBe(1) })\n`,
      afterText: `import { expect, it } from 'vitest'\nit('ok', () => { expect(1).toBe(1) })\nit('more', () => { expect(2).toBe(2) })\n`
    }])
    expect(cleanEdit.failures).toEqual([])
  })

  it('follows a git move before a full rewrite and rejects an unmapped deletion', async () => {
    const old = "it('before', () => expect(prepare()).toBeReady())\n"
    const dir = await createSyntheticRepo({ 'old.test.ts': old, 'kept.test.ts': old + '// independent\n' })
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    git('init', '--quiet')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@localhost')
    git('config', 'commit.gpgsign', 'false')
    git('add', '.')
    git('commit', '-qm', 'baseline')
    const base = git('rev-parse', 'HEAD')
    git('mv', 'old.test.ts', 'new.test.ts')
    git('commit', '-qm', 'move')
    await writeFile(path.join(dir, 'new.test.ts'), "it('after', () => restore())\n")
    git('rm', 'kept.test.ts')
    git('commit', '-qam', 'rewrite')
    const { testChanges, evaluateTestPolicy } = await loadSelfTestPolicy()
    const changes = testChanges(base, 'HEAD', dir)
    expect(changes).toContainEqual({ status: 'R', file: 'new.test.ts', beforeText: old, afterText: "it('after', () => restore())\n" })
    const { failures } = evaluateTestPolicy(changes)
    expect(failures).toContain('kept.test.ts was deleted')
    expect(failures.some(reason => reason.includes('zero expect/assert calls'))).toBe(true)
  })

  it('TestAuthorService instructs behavioral assertions and rejects plans with internal relative vi.mock or assertionless it blocks', async () => {
    const task = {
      id: 'task', title: 'Login', details: 'Check login', status: 'running', agent: 'claude',
      conversationId: '00000000-0000-4000-8000-000000000001',
      repos: [{ path: '/code', worktreePath: null, branch: null, startRef: null, start: null }], dependsOn: []
    } as unknown as Task
    const conv = { id: '00000000-0000-4000-8000-000000000002' } as unknown as Conversation

    const makeChats = (plan: HiddenTestPlan) => {
      const sent: string[] = []
      const chats = {
        create: async () => conv,
        continue: async () => conv,
        send: async (_id: string, message: string) => { sent.push(message) },
        chatPage: () => ({ items: [] }),
        waitForTurn: async () => true,
        messages: () => [{ role: 'assistant', complete: true, text: JSON.stringify(plan) }],
        stop: async () => {}
      } as unknown as Pick<ConversationService, 'create' | 'continue' | 'send' | 'chatPage' | 'messages' | 'stop' | 'waitForTurn'>
      return { chats, sent }
    }

    const relMock = ['vi.', 'mock', "('./service', () => ({}))"].join('')
    const withRelativeMock = makeChats({
      command: 'pnpm test',
      files: [{ path: 'tests/a.test.ts', content: `${relMock}\nit('works', () => { expect(1).toBe(1) })` }],
      note: 'mocked',
      timeoutMs: 60_000
    })
    expect(await new TestAuthorService(withRelativeMock.chats).author(task)).toBeNull()
    expect(withRelativeMock.sent[0]).toContain('vi.mock')
    expect(withRelativeMock.sent[0]).toContain('expect / assert')

    const withNoAssert = makeChats({
      command: 'pnpm test',
      files: [{ path: 'tests/a.test.ts', content: `it('empty', () => { const a = 1 })` }],
      note: 'empty',
      timeoutMs: 60_000
    })
    expect(await new TestAuthorService(withNoAssert.chats).author(task)).toBeNull()

    const validPlan: HiddenTestPlan = {
      command: 'pnpm test',
      files: [{ path: 'tests/a.test.ts', content: `it('works', () => { expect(1).toBe(1) })` }],
      note: 'real test',
      timeoutMs: 60_000
    }
    const valid = makeChats(validPlan)
    expect(await new TestAuthorService(valid.chats).author(task)).toEqual(validPlan)
  })
})
