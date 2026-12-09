import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { gitCommit, installedRoot, resolveBuildInfo } from './build-info'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'conclave-build-info-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function installedExecutable(root: string): string {
  return join(root, 'runtime', 'node')
}

async function writeBuildInfo(root: string, info: Record<string, unknown>): Promise<string> {
  const file = join(root, 'build-info.json')
  await writeFile(file, JSON.stringify(info))
  return file
}

it('reads the file named by CONCLAVE_BUILD_INFO before the installation copy', async () => {
  const root = await tempRoot()
  const override = await tempRoot()
  const installed = await writeBuildInfo(root, { version: '0.1.0', commit: 'bbbbbbb', builtAt: 'old' })
  const chosen = await writeBuildInfo(override, {
    version: '0.2.0', commit: 'aaaaaaa', builtAt: '2026-01-02T03:04:05.000Z'
  })
  expect(installed).not.toBe(chosen)
  const info = resolveBuildInfo({
    env: { CONCLAVE_BUILD_INFO: chosen },
    execPath: installedExecutable(root),
    moduleRoot: root
  })
  expect(info).toMatchObject({ version: '0.2.0', commit: 'aaaaaaa', builtAt: '2026-01-02T03:04:05.000Z' })
})

it('reads an installation build-info.json and hashes the daemon beside it', async () => {
  const root = await tempRoot()
  await mkdir(join(root, 'runtime'), { recursive: true })
  await writeFile(join(root, 'runtime', 'node'), '')
  await writeFile(join(root, 'runtime', 'conclave-daemon'), 'daemon-bytes')
  await writeBuildInfo(root, { version: '0.2.0', commit: 'abc1234', builtAt: '2026-01-02T03:04:05.000Z' })
  const info = resolveBuildInfo({ env: {}, execPath: installedExecutable(root), moduleRoot: join(root, 'absent') })
  expect(info).toMatchObject({ version: '0.2.0', commit: 'abc1234', builtAt: '2026-01-02T03:04:05.000Z' })
  expect(info.daemonSha256).toBe(createHash('sha256').update('daemon-bytes').digest('hex'))
  expect(installedRoot(installedExecutable(root))).toBe(root)
})

it('falls back to a short HEAD sha from .git/HEAD and its loose ref', async () => {
  const root = await tempRoot()
  await mkdir(join(root, '.git', 'refs', 'heads'), { recursive: true })
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  await writeFile(join(root, '.git', 'refs', 'heads', 'main'), '1234567890abcdef1234567890abcdef12345678\n')
  expect(gitCommit(root)).toBe('1234567')
  expect(resolveBuildInfo({ env: {}, execPath: join(root, 'node'), moduleRoot: root }).commit).toBe('1234567')
})

it('resolves a ref from packed-refs when no loose ref exists', async () => {
  const root = await tempRoot()
  await mkdir(join(root, '.git'), { recursive: true })
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/feature\n')
  await writeFile(join(root, '.git', 'packed-refs'), [
    '# pack-refs with: peeled fully-peeled sorted',
    'fedcba9876543210fedcba9876543210fedcba98 refs/heads/main',
    'abcdef0123456789abcdef0123456789abcdef01 refs/heads/feature'
  ].join('\n'))
  expect(gitCommit(root)).toBe('abcdef0')
})

it('reads a detached HEAD and a linked worktree common directory', async () => {
  const root = await tempRoot()
  const common = join(root, 'common.git')
  const worktree = join(root, 'worktree.git')
  await mkdir(common, { recursive: true })
  await mkdir(worktree, { recursive: true })
  await writeFile(join(root, '.git'), `gitdir: ${worktree}\n`)
  await writeFile(join(worktree, 'HEAD'), 'ref: refs/heads/main\n')
  await writeFile(join(worktree, 'commondir'), '../common.git\n')
  await writeFile(join(common, 'packed-refs'), '9999999999999999999999999999999999999999 refs/heads/main\n')
  expect(gitCommit(root)).toBe('9999999')
  await writeFile(join(worktree, 'HEAD'), 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n')
  expect(gitCommit(root)).toBe('deadbee')
})

it('reports missing fields as undefined instead of throwing', async () => {
  const root = await tempRoot()
  const info = resolveBuildInfo({ env: {}, execPath: join(root, 'node'), moduleRoot: root })
  expect(info).toEqual({ version: undefined, commit: undefined, builtAt: undefined, daemonSha256: null })
  await writeFile(join(root, 'build-info.json'), '{ not json')
  expect(resolveBuildInfo({ env: {}, execPath: join(root, 'node'), moduleRoot: root }).commit).toBeUndefined()
})
