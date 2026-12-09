import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

export type BuildInfo = {
  version?: string
  commit?: string
  builtAt?: string
  // null when neither the archive nor this checkout ships a daemon binary.
  daemonSha256: string | null
}

export type BuildInfoOptions = {
  env?: NodeJS.ProcessEnv
  execPath?: string
  moduleRoot?: string
}

const moduleRoot = fileURLToPath(new URL('../../../', import.meta.url))
let cached: BuildInfo | undefined

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function shortSha(value: string | undefined): string | undefined {
  const sha = value?.trim()
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : undefined
}

// The archive lays Node out as <root>/runtime/node.
export function installedRoot(execPath: string): string | null {
  const runtime = path.dirname(execPath)
  return path.basename(execPath) === 'node' && path.basename(runtime) === 'runtime' ? path.dirname(runtime) : null
}

function gitDir(root: string): string | null {
  const dotGit = path.join(root, '.git')
  if (existsSync(path.join(dotGit, 'HEAD'))) return dotGit
  try {
    const pointer = readFileSync(dotGit, 'utf8').trim()
    const match = /^gitdir:\s*(.+)$/.exec(pointer)
    return match?.[1] ? path.resolve(root, match[1]) : null
  } catch {
    return null
  }
}

// A linked worktree keeps its HEAD apart from the refs and packed-refs of the common directory.
function commonDir(dir: string): string {
  try {
    const pointer = readFileSync(path.join(dir, 'commondir'), 'utf8').trim()
    return pointer ? path.resolve(dir, pointer) : dir
  } catch {
    return dir
  }
}

export function gitCommit(root: string): string | undefined {
  try {
    const dir = gitDir(root)
    if (!dir) return undefined
    const head = readFileSync(path.join(dir, 'HEAD'), 'utf8').trim()
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1]
    if (!ref) return shortSha(head)
    const common = commonDir(dir)
    const loose = path.join(common, ref)
    if (existsSync(loose)) return shortSha(readFileSync(loose, 'utf8'))
    const packed = readFileSync(path.join(common, 'packed-refs'), 'utf8')
    for (const line of packed.split('\n')) {
      if (line.startsWith('#') || line.startsWith('^')) continue
      const [sha, name] = line.trim().split(/\s+/)
      if (name === ref) return shortSha(sha)
    }
  } catch {
    return undefined
  }
  return undefined
}

function daemonSha256(file: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

const RecordedBuildInfo = z.object({
  version: z.string().optional(),
  commit: z.string().optional(),
  builtAt: z.string().optional()
})

function readBuildInfoFile(file: string): BuildInfo | null {
  try {
    const parsed = RecordedBuildInfo.safeParse(JSON.parse(readFileSync(file, 'utf8')))
    if (!parsed.success) return null
    return {
      version: text(parsed.data.version),
      commit: text(parsed.data.commit),
      builtAt: text(parsed.data.builtAt),
      daemonSha256: null
    }
  } catch {
    return null
  }
}

export function resolveBuildInfo(options: BuildInfoOptions = {}): BuildInfo {
  const env = options.env ?? process.env
  const execPath = options.execPath ?? process.execPath
  const root = options.moduleRoot ?? moduleRoot
  const installed = installedRoot(execPath)
  const candidates = [
    env.CONCLAVE_BUILD_INFO,
    installed ? path.join(installed, 'build-info.json') : undefined,
    path.join(root, 'build-info.json')
  ].filter((file): file is string => Boolean(file))
  const recorded = candidates.map(readBuildInfoFile).find((info): info is BuildInfo => info !== null)
  const binaryRoot = installed ?? root
  return {
    ...(recorded ?? { commit: undefined, builtAt: undefined, version: undefined, daemonSha256: null }),
    commit: recorded?.commit ?? gitCommit(root),
    daemonSha256: daemonSha256(path.join(binaryRoot, 'runtime', 'conclave-daemon'))
  }
}

// Startup reads its own build once; the idle check reads the disk again through resolveBuildInfo.
export function buildInfo(): BuildInfo {
  cached ??= resolveBuildInfo()
  return cached
}
