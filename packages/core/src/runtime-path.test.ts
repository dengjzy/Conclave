import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveCommand } from '@conclave/protocol/node'
import { buildAugmentedPath, discoverUserBinDirs, mergeRuntimeEnv, pathEnvKey } from './runtime-path'

let home: string
beforeEach(() => { home = mkdtempSync(path.join(os.tmpdir(), 'conclave-runtime-path-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))
function directory(relative: string): string {
  const dir = path.join(home, relative)
  mkdirSync(dir, { recursive: true })
  return dir
}
const linux = (env: NodeJS.ProcessEnv = {}) => ({ home, env, platform: 'linux' as const })

function nodeBins(root: string) {
  return ['v20.12.0', 'v22.9.0', 'v22.10.0', 'v24.1.0'].map(version => directory(`${root}/versions/node/${version}/bin`))
}

describe('user runtime directories', () => {
  it.each([['lts/*', 0], ['node', 3], ['22', 2], ['v22.x', 2], ['v22.9.0', 1]])('resolves NVM default %s against installed versions', (alias, index) => {
    const bins = nodeBins('custom-nvm')
    const aliases = directory('custom-nvm/alias/lts')
    writeFileSync(path.join(aliases, '..', 'default'), `${alias}\n`)
    writeFileSync(path.join(aliases, '*'), 'lts/iron\n')
    writeFileSync(path.join(aliases, 'iron'), 'v20.12.0\n')
    const result = discoverUserBinDirs(linux({ NVM_DIR: path.join(home, 'custom-nvm') }))
    expect(result.filter(dir => bins.includes(dir))).toEqual([bins[index]])
  })

  it('falls back to highest installed semver with missing, broken or cyclic aliases', () => {
    const bins = nodeBins('.nvm')
    const highest = directory('.nvm/versions/node/v101.0.0/bin')
    directory('.nvm/versions/node/v999.0.0')
    directory('.nvm/versions/node/not-a-version/bin')
    const aliases = directory('.nvm/alias')
    writeFileSync(path.join(aliases, 'cycle'), 'default')
    const dirs = [...bins, highest]
    expect(discoverUserBinDirs(linux()).filter(dir => dirs.includes(dir))).toEqual([highest])
    for (const alias of ['v30', 'lts/*', 'cycle', '../outside']) {
      writeFileSync(path.join(aliases, 'default'), alias)
      expect(discoverUserBinDirs(linux()).filter(dir => dirs.includes(dir))).toEqual([highest])
    }
  })

  it('chooses FNM default, current or highest installed version in priority order', () => {
    const older = directory('.local/share/fnm/node-versions/v22.9.0/installation/bin')
    const newer = directory('.local/share/fnm/node-versions/v22.10.0/installation/bin')
    const found = () => discoverUserBinDirs(linux()).filter(dir => dir.includes('/fnm/'))
    expect(found()).toEqual([newer])
    expect(found()).not.toContain(older)
    const current = directory('.local/share/fnm/current/bin')
    expect(found()).toEqual([current])
    const selected = directory('.local/share/fnm/aliases/default/bin')
    expect(found()).toEqual([selected])
    const custom = directory('custom FNM/current/bin')
    expect(discoverUserBinDirs(linux({ FNM_DIR: path.join(home, 'custom FNM') }))).toContain(custom)
    rmSync(path.join(home, '.local/share/fnm'), { recursive: true })
    const mac = directory('Library/Application Support/fnm/current/bin')
    expect(discoverUserBinDirs({ ...linux(), platform: 'darwin' })).toContain(mac)
  })

  it('finds installed package managers and user toolchains, respecting overrides', () => {
    const dirs = ['volta/bin', '.local/share/mise/shims', 'asdf/shims', '.nodenv/shims', 'pnpm', '.local/share/pnpm',
      'Library/pnpm', 'bun/bin', '.bun/bin', '.npm-global/bin', '.local/bin', '.cargo/bin'].map(directory)
    const env = { VOLTA_HOME: path.join(home, 'volta'), ASDF_DATA_DIR: path.join(home, 'asdf'), PNPM_HOME: path.join(home, 'pnpm'), BUN_INSTALL: path.join(home, 'bun') }
    const defaultVolta = directory('.volta/bin')
    const defaultAsdf = directory('.asdf/shims')
    expect(discoverUserBinDirs(linux(env)).filter(dir => dir.startsWith(home))).toEqual(dirs)
    expect(discoverUserBinDirs(linux())).toEqual(expect.arrayContaining([defaultVolta, defaultAsdf]))
  })

  it('keeps base entries byte-for-byte and appends extra, discovered and login directories once', () => {
    const base = directory('base')
    const extra = directory('extra')
    const runtime = directory('runtime')
    const user = directory('.local/bin')
    const login = directory('login')
    const basePath = `${base}/:/missing::${base}`
    const result = buildAugmentedPath({ ...linux(), basePath, extraDirs: [extra, `${extra}/`, 'relative', '/not-present', base],
      execPath: path.join(runtime, 'node'), loginShellPath: [user, extra, login] })
    expect(result.split(':').slice(0, 7)).toEqual([...basePath.split(':'), extra, runtime, user])
    expect(result.split(':').slice(7).filter(dir => dir.startsWith(home))).toEqual([login])
  })

  it('resolves npm when the systemd service PATH only supplies node', () => {
    const node = directory('runtime')
    const nvm = directory('.nvm/versions/node/v22.10.0/bin')
    const npm = path.join(nvm, 'npm')
    writeFileSync(path.join(node, 'node'), '', { mode: 0o755 })
    writeFileSync(npm, '', { mode: 0o755 })
    expect(resolveCommand('npm', home, { PATH: node })).toBeNull()
    const augmented = buildAugmentedPath({ ...linux(), basePath: node })
    expect(resolveCommand('npm', home, { PATH: augmented })).toBe(npm)
    expect(resolveCommand('node', home, { PATH: augmented })).toBe(path.join(node, 'node'))
  })

  it('keeps prepared, command and inherited Windows paths in precedence order under one key', () => {
    const runtime = { Path: 'C:\\Runtime;C:\\Other' }
    const command = { PATH: 'C:\\Command;c:\\runtime\\', CONFIG: 'command' }
    const prepared = { Path: 'C:\\Prepared;c:\\COMMAND', CONFIG: 'prepared' }
    expect(mergeRuntimeEnv(runtime, [command, prepared], 'win32')).toEqual({
      Path: 'C:\\Prepared;c:\\COMMAND;c:\\runtime\\;C:\\Other', CONFIG: 'prepared'
    })
  })

  it('preserves Windows Path spelling, spaces, and case-insensitive precedence', () => {
    const env = { Path: 'C:\\Tools' }
    expect(pathEnvKey(env, 'win32')).toBe('Path')
    expect(pathEnvKey({ PATH: 'C:\\Tools' }, 'win32')).toBe('PATH')
    expect(pathEnvKey(env, 'linux')).toBe('PATH')
    const extra = 'C:\\User Tools\\bin'
    const value = buildAugmentedPath({ platform: 'win32', home: 'C:\\User', env, basePath: env.Path,
      extraDirs: ['c:\\tools\\', extra], loginShellPath: [extra.toLowerCase()], files: { isDirectory: () => true, read: () => undefined, entries: () => [] } })
    expect(value.split(';').slice(0, 2)).toEqual([env.Path, extra])
    expect(value.toLowerCase().split(';').filter(dir => dir === extra.toLowerCase())).toHaveLength(1)
  })
})
