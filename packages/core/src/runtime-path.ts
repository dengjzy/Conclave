import { execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import semver from 'semver'

type PathFiles = {
  isDirectory(dir: string): boolean
  entries(dir: string): string[]
  read(file: string): string | undefined
}
const disk: PathFiles = {
  isDirectory: dir => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false,
  entries: dir => { try { return readdirSync(dir) } catch { return [] } },
  read: file => { try { return readFileSync(file, 'utf8') } catch { return undefined } }
}

type UserBinOptions = { platform: NodeJS.Platform; home: string; env: NodeJS.ProcessEnv; files?: PathFiles }

function existingDir(files: PathFiles, dir: string): boolean {
  try { return files.isDirectory(dir) } catch { return false }
}

export function pathEnvKey(env: NodeJS.ProcessEnv, platform = process.platform): string {
  return platform === 'win32' ? Object.keys(env).sort().find(key => key.toUpperCase() === 'PATH') ?? 'Path' : 'PATH'
}

function nodeVersions(root: string, suffix: string, files: PathFiles, paths: typeof path.posix) {
  return files.entries(root).flatMap(name => {
    const version = semver.valid(name)
    const bin = paths.join(root, name, suffix)
    return version && existingDir(files, bin) ? [{ version, bin }] : []
  }).sort((a, b) => semver.rcompare(a.version, b.version))
}

function nvmBin(root: string, files: PathFiles, paths: typeof path.posix): string | undefined {
  const versions = nodeVersions(paths.join(root, 'versions/node'), 'bin', files, paths)
  if (!versions.length) return undefined
  const seen = new Set<string>()
  let alias = 'default'
  while (!seen.has(alias) && /^(?:[\w.-]+|lts\/[\w*-]+)$/.test(alias) && alias !== '.' && alias !== '..') {
    seen.add(alias)
    if (alias === 'node' || alias === 'stable') break
    const range = semver.validRange(alias)
    if (range) return versions.find(({ version }) => semver.satisfies(version, range))?.bin ?? versions[0]?.bin
    const next = files.read(paths.join(root, 'alias', alias))?.trim()
    if (!next) break
    alias = next
  }
  return versions[0]?.bin
}

function fnmBin(root: string, files: PathFiles, paths: typeof path.posix): string | undefined {
  return ['aliases/default/bin', 'current/bin'].map(dir => paths.join(root, dir)).find(dir => existingDir(files, dir))
    ?? nodeVersions(paths.join(root, 'node-versions'), 'installation/bin', files, paths)[0]?.bin
}

export function discoverUserBinDirs({ platform, home, env, files = disk }: UserBinOptions): string[] {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const atHome = (dir: string) => paths.join(home, dir)
  const fnm = [env.FNM_DIR, atHome('.local/share/fnm'), atHome('.fnm'), atHome('Library/Application Support/fnm')]
    .filter(Boolean).flatMap(root => root ? fnmBin(root, files, paths) ?? [] : [])[0]
  return [
    platform !== 'win32' ? nvmBin(env.NVM_DIR ?? atHome('.nvm'), files, paths) : undefined, fnm,
    paths.join(env.VOLTA_HOME ?? atHome('.volta'), 'bin'), atHome('.local/share/mise/shims'),
    paths.join(env.ASDF_DATA_DIR ?? atHome('.asdf'), 'shims'), atHome('.nodenv/shims'),
    env.PNPM_HOME, atHome('.local/share/pnpm'), atHome('Library/pnpm'),
    env.BUN_INSTALL && paths.join(env.BUN_INSTALL, 'bin'), atHome('.bun/bin'),
    atHome('.npm-global/bin'), atHome('.local/bin'), atHome('.cargo/bin'),
    ...(platform === 'win32' ? [] : ['/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin', '/snap/bin'])
  ].filter((dir): dir is string => Boolean(dir && existingDir(files, dir)))
}

type AugmentOptions = UserBinOptions & {
  basePath: string
  extraDirs?: readonly string[]
  execPath?: string
  loginShellPath?: readonly string[]
}

function directoryKey(dir: string, platform: NodeJS.Platform): string {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const normalized = paths.normalize(dir)
  const key = normalized === paths.parse(normalized).root ? normalized : normalized.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '')
  return platform === 'win32' ? key.toLowerCase() : key
}

export function buildAugmentedPath({ basePath, extraDirs = [], execPath, loginShellPath = [], ...options }: AugmentOptions): string {
  const { platform, files = disk } = options
  const paths = platform === 'win32' ? path.win32 : path.posix
  const entries = basePath ? basePath.split(paths.delimiter) : []
  const key = (dir: string) => directoryKey(dir, platform)
  const seen = new Set(entries.filter(Boolean).map(key))
  for (const dir of [...extraDirs, ...(execPath ? [paths.dirname(execPath)] : []), ...discoverUserBinDirs(options), ...loginShellPath]) {
    if (!paths.isAbsolute(dir) || dir.includes(paths.delimiter) || seen.has(key(dir)) || !existingDir(files, dir)) continue
    seen.add(key(dir))
    entries.push(dir)
  }
  return entries.join(paths.delimiter)
}

const execute = promisify(execFile)
const loginPaths = new Map<string, Promise<string[]>>()
const PATH_MARKER = '__CONCLAVE_LOGIN_PATH__'

function loginPath(env: NodeJS.ProcessEnv): Promise<string[]> {
  const shell = env.SHELL
  if (process.platform === 'win32' || !shell || !path.isAbsolute(shell) || !/^(?:sh|bash|dash|zsh|ksh)$/.test(path.basename(shell))) return Promise.resolve([])
  const cached = loginPaths.get(shell)
  if (cached) return cached
  // Startup files can print banners, or hang while waiting for input.
  const probe = execute(shell, ['-l', '-c', `printf '\\n${PATH_MARKER}%s${PATH_MARKER}\\n' "$PATH"`], {
    env, timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 64 * 1024
  }).then(({ stdout }) => stdout.split(PATH_MARKER)[1]?.split(path.delimiter) ?? [], () => [])
  loginPaths.set(shell, probe)
  return probe
}

export async function runtimeSearchPath(extraDirs: readonly string[] = []): Promise<string> {
  const env = process.env
  const key = pathEnvKey(env)
  return buildAugmentedPath({
    platform: process.platform, home: os.homedir(), env, basePath: env[key] ?? '', extraDirs,
    execPath: process.execPath, loginShellPath: await loginPath(env)
  })
}

export async function resolveAugmentedRuntimePath(extraDirs: readonly string[] = []): Promise<Record<string, string>> {
  return { [pathEnvKey(process.env)]: await runtimeSearchPath(extraDirs) }
}

type LaunchEnv = Record<string, string> | null | undefined

// The daemon inherits its own environment. Only send launch overrides and Core's executable path.
export function mergeRuntimeEnv(runtime: Record<string, string>, layers: readonly LaunchEnv[], platform = process.platform): Record<string, string> {
  const key = pathEnvKey(runtime, platform)
  const delimiter = platform === 'win32' ? ';' : ':'
  const env: Record<string, string> = {}
  const paths = [runtime[key] ?? '']
  for (const layer of layers) {
    if (!layer) continue
    const pathKey = pathEnvKey(layer, platform)
    if (layer[pathKey]) paths.unshift(layer[pathKey])
    for (const [name, value] of Object.entries(layer)) {
      if ((platform === 'win32' ? name.toUpperCase() : name) !== 'PATH') env[name] = value
    }
  }
  const seen = new Set<string>()
  env[key] = paths.flatMap(value => value.split(delimiter)).filter(dir => {
    const id = directoryKey(dir, platform)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  }).join(delimiter)
  return env
}

export async function runtimeLaunchEnv(...layers: LaunchEnv[]): Promise<Record<string, string>> {
  return mergeRuntimeEnv(await resolveAugmentedRuntimePath(), layers)
}

export async function runtimeProcessEnv(overrides?: Record<string, string>): Promise<NodeJS.ProcessEnv> {
  return { ...process.env, ...await runtimeLaunchEnv(overrides) }
}

export function appendPathDir(currentPath: string | undefined, dir: string): string {
  if (!currentPath) return dir
  const key = directoryKey(dir, process.platform)
  return currentPath.split(path.delimiter).some(each => directoryKey(each, process.platform) === key) ? currentPath : `${currentPath}${path.delimiter}${dir}`
}
