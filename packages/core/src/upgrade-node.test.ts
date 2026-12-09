import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'

const script = fileURLToPath(new URL('../../../scripts/upgrade-node.sh', import.meta.url))

const shellStub = (body: string) => `#!/bin/sh\n${body}\n`
const NODE_STUB = shellStub(`input=$(cat)
case "$input" in
  *active.length*) printf '%s' "\${STUB_ACTIVE_SESSIONS:-0}" ;;
  *readLocalCore*)
    if [ "\${STUB_HEALTH_FAIL:-0}" = 1 ]; then exit 1; fi
    exit 0
    ;;
esac
exit 0`)
const CONCLAVE_STUB = shellStub(`if [ "\${1:-}" = ls ]; then printf '%s\\n' "\${STUB_SESSIONS:-[]}"; exit 0; fi
exit 0`)
const SYSTEMCTL_STUB = shellStub('printf \'%s\\n\' "$*" >> "$STUB_SYSTEMCTL_LOG"')

type Fixture = {
  root: string
  home: string
  installed: string
  previous: string
  archive: string
  env: NodeJS.ProcessEnv
  log: string
}

const roots: string[] = []

async function executable(file: string, body: string): Promise<void> {
  await writeFile(file, body)
  await chmod(file, 0o755)
}

async function fixture(options: { oldDaemon: string; newDaemon: string; active?: number; healthFails?: boolean }): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'conclave-upgrade-'))
  roots.push(root)
  const home = join(root, 'home')
  const installed = join(home, '.local', 'opt', 'conclave-node')
  await mkdir(join(installed, 'runtime'), { recursive: true })
  await executable(join(installed, 'conclave'), CONCLAVE_STUB)
  await executable(join(installed, 'runtime', 'node'), NODE_STUB)
  await writeFile(join(installed, 'runtime', 'conclave-daemon'), options.oldDaemon)
  await writeFile(join(installed, 'version.txt'), 'old')

  const source = join(root, 'package', 'conclave-node')
  await mkdir(join(source, 'runtime'), { recursive: true })
  await executable(join(source, 'conclave'), CONCLAVE_STUB)
  await executable(join(source, 'runtime', 'node'), NODE_STUB)
  await writeFile(join(source, 'runtime', 'conclave-daemon'), options.newDaemon)
  await writeFile(join(source, 'version.txt'), 'new')
  const archive = join(root, 'node.tar.gz')
  execFileSync('tar', ['-czf', archive, '-C', join(root, 'package'), 'conclave-node'])

  const bin = join(root, 'bin')
  await mkdir(bin)
  await executable(join(bin, 'systemctl'), SYSTEMCTL_STUB)
  const log = join(root, 'systemctl.log')
  await writeFile(log, '')
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`,
    STUB_SESSIONS: JSON.stringify(options.active ? [{ chat: { turn: 'running' } }, { chat: { turn: 'running' } }] : []),
    STUB_ACTIVE_SESSIONS: String(options.active ?? 0), STUB_HEALTH_FAIL: options.healthFails ? '1' : '0',
    STUB_SYSTEMCTL_LOG: log
  }
  delete env.CONCLAVE_NODE_INSTALL_ROOT
  delete env.CONCLAVE_SYSTEMCTL
  return { root, home, installed, previous: join(home, '.local', 'opt', 'conclave-node.previous'), archive, env, log }
}

function upgrade(node: Fixture, ...args: string[]) {
  return spawnSync('sh', [script, node.archive, ...args], { env: node.env, encoding: 'utf8' })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('restarts only Core when the daemon binary is unchanged', async () => {
  const node = await fixture({ oldDaemon: 'same-daemon', newDaemon: 'same-daemon' })
  const result = upgrade(node)
  expect(result.status, result.stderr).toBe(0)
  expect((await readFile(node.log, 'utf8')).trim().split('\n')).toEqual(['--user restart conclave-node-core.service'])
  expect(await readFile(join(node.installed, 'version.txt'), 'utf8')).toBe('new')
  expect(existsSync(node.previous)).toBe(false)
})

it('refuses to replace a changed daemon while sessions are running', async () => {
  const node = await fixture({ oldDaemon: 'old-daemon', newDaemon: 'new-daemon', active: 2 })
  const result = upgrade(node)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('2 active session')
  expect(await readFile(node.log, 'utf8')).toBe('')
  expect(await readFile(join(node.installed, 'version.txt'), 'utf8')).toBe('old')
  expect(existsSync(node.previous)).toBe(false)
})

it('restarts the daemon and Core with --force, even with running sessions', async () => {
  const node = await fixture({ oldDaemon: 'old-daemon', newDaemon: 'new-daemon', active: 2 })
  const result = upgrade(node, '--force')
  expect(result.status, result.stderr).toBe(0)
  expect((await readFile(node.log, 'utf8')).trim().split('\n')).toEqual([
    '--user restart conclave-node-daemon.service',
    '--user restart conclave-node-core.service'
  ])
  expect(await readFile(join(node.installed, 'version.txt'), 'utf8')).toBe('new')
})

it('keeps .previous and prints rollback steps when the new Core never becomes healthy', async () => {
  const node = await fixture({ oldDaemon: 'same-daemon', newDaemon: 'same-daemon', healthFails: true })
  const result = upgrade(node)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('roll back')
  expect(result.stderr).toContain(node.previous)
  expect(existsSync(node.previous)).toBe(true)
  expect(await readFile(join(node.previous, 'version.txt'), 'utf8')).toBe('old')
})
