import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, constants, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  AcpBinaryPlatformTarget,
  AcpInstalledAgent,
  AcpPackageDistribution,
  AcpRegistryEntry,
  type AcpDistributionKind
} from '@conclave/protocol'
import { readJsonIfExists, writePrivateJson } from '@conclave/protocol/node'
import type { AgentCommand } from './agent-command'
import type { ChatStageOptions } from './chat-driver'
import type { AcpDialect } from './agents/acp/acp-dialect'
import { AcpDriver } from './agents/acp/acp-driver'
import { Rejection } from './rejection'

const execFileAsync = promisify(execFile)

export const DEFAULT_ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const CACHE_TTL_MS = 5 * 60_000
const MAX_REGISTRY_BYTES = 2 * 1024 * 1024
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024

const SafeId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/)
const SafeVersion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/)
const EXACT_NPM_PKG = /^(?:@[^/@\s]+\/[^@\s]+|[a-z0-9][a-z0-9._-]*)@v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/i
const EXACT_UV_PKG = /^[a-z0-9][a-z0-9._-]*(?:@|==)v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/i

const RawRegistryAgent = z.object({
  id: SafeId,
  name: z.string().trim().min(1).max(160),
  version: SafeVersion,
  description: z.string().max(1024).optional().default(''),
  repository: z.string().max(500).optional(),
  distribution: z.object({
    binary: z.record(z.string(), AcpBinaryPlatformTarget).optional(),
    npx: AcpPackageDistribution.optional(),
    uvx: AcpPackageDistribution.optional()
  })
})
type RawRegistryAgent = z.infer<typeof RawRegistryAgent>

const RawRegistryDocument = z.object({
  version: z.union([z.string(), z.number()]).optional(),
  agents: z.array(RawRegistryAgent)
})
type RawRegistryDocument = z.infer<typeof RawRegistryDocument>

const InstalledCatalog = z.object({
  version: z.literal(1),
  agents: z.array(AcpInstalledAgent)
})
type InstalledCatalog = z.infer<typeof InstalledCatalog>

export function acpPlatformKey(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  const osPart = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : platform === 'win32' ? 'windows' : null
  const archPart = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  return osPart && archPart ? `${osPart}-${archPart}` : null
}

function insideDirectory(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

export function standardAcpDialect(name: string, id: string): AcpDialect {
  return {
    name,
    idPrefix: `acp-${id}`,
    modes: { ask: 'default', acceptEdits: 'accept-edits', bypass: 'auto', plan: 'plan' }
  }
}

export class AcpRegistryService {
  private readonly registryUrl: string
  private readonly platformKey: string | null
  private readonly now: () => number
  private cached: { fetchedAt: number; agents: RawRegistryAgent[] } | null = null
  private installed: AcpInstalledAgent[] = []
  private loaded = false

  constructor(
    private readonly root: string,
    options: { registryUrl?: string; platformKey?: string | null; now?: () => number } = {}
  ) {
    this.registryUrl = options.registryUrl ?? DEFAULT_ACP_REGISTRY_URL
    this.platformKey = options.platformKey === undefined ? acpPlatformKey() : options.platformKey
    this.now = options.now ?? Date.now
  }

  private get cachePath(): string {
    return path.join(this.root, 'registry-cache.json')
  }

  private get installedPath(): string {
    return path.join(this.root, 'installed.json')
  }

  async load(): Promise<void> {
    if (this.loaded) return
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const raw = await readJsonIfExists(this.installedPath)
    if (raw !== undefined) {
      const parsed = InstalledCatalog.safeParse(raw)
      if (parsed.success) this.installed = parsed.data.agents
    }
    const cachedRaw = await readJsonIfExists(this.cachePath)
    if (cachedRaw !== undefined) {
      const parsed = z.object({ fetchedAt: z.number(), agents: z.array(RawRegistryAgent) }).safeParse(cachedRaw)
      if (parsed.success) this.cached = parsed.data
    }
    this.loaded = true
  }

  private async saveInstalled(): Promise<void> {
    await writePrivateJson(this.installedPath, { version: 1, agents: this.installed } satisfies InstalledCatalog)
  }

  private async fetchIndex(refresh = false): Promise<RawRegistryAgent[]> {
    await this.load()
    if (!refresh && this.cached && this.now() - this.cached.fetchedAt < CACHE_TTL_MS) {
      return this.cached.agents
    }
    try {
      const response = await fetch(this.registryUrl, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = await response.text()
      if (Buffer.byteLength(text) > MAX_REGISTRY_BYTES) throw new Error('ACP registry index too large')
      const doc = RawRegistryDocument.parse(JSON.parse(text))
      this.cached = { fetchedAt: this.now(), agents: doc.agents }
      await writePrivateJson(this.cachePath, this.cached)
      return doc.agents
    } catch (error) {
      if (this.cached) return this.cached.agents
      throw new Rejection('acp-registry-unavailable', `无法获取 ACP Registry 列表：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private distributionKinds(agent: RawRegistryAgent): AcpDistributionKind[] {
    const kinds: AcpDistributionKind[] = []
    if (this.platformKey && agent.distribution.binary?.[this.platformKey]) kinds.push('binary')
    if (agent.distribution.npx) kinds.push('npx')
    if (agent.distribution.uvx) kinds.push('uvx')
    return kinds
  }

  async search(options: { query?: string; refresh?: boolean } = {}): Promise<AcpRegistryEntry[]> {
    const agents = await this.fetchIndex(options.refresh)
    const needle = options.query?.trim().toLowerCase() ?? ''
    return agents
      .filter((agent) => !needle || agent.id.toLowerCase().includes(needle) || agent.name.toLowerCase().includes(needle) || agent.description.toLowerCase().includes(needle))
      .slice(0, 40)
      .map((agent) => {
        const kinds = this.distributionKinds(agent)
        return {
          id: agent.id,
          name: agent.name,
          version: agent.version,
          description: agent.description,
          ...(agent.repository ? { repository: agent.repository } : {}),
          distributionKinds: kinds,
          supportedOnCurrentPlatform: kinds.length > 0
        }
      })
  }

  async list(): Promise<AcpInstalledAgent[]> {
    await this.load()
    const latestById = new Map((this.cached?.agents ?? []).map((agent) => [agent.id, agent.version]))
    return this.installed.map((entry) => ({
      ...entry,
      latestVersion: latestById.get(entry.id) ?? entry.latestVersion
    }))
  }

  async getInstalled(id: string): Promise<AcpInstalledAgent | null> {
    await this.load()
    return this.installed.find((entry) => entry.id === id) ?? null
  }

  async install(id: string): Promise<AcpInstalledAgent> {
    const agents = await this.fetchIndex(true)
    const entry = agents.find((agent) => agent.id === id)
    if (!entry) throw new Rejection('acp-agent-not-found', `ACP Registry 中未找到 ${id}`)
    const existing = this.installed.find((item) => item.id === id)
    if (existing && existing.version === entry.version) {
      const ok = await access(existing.command, constants.X_OK).then(() => true, () => false)
      if (ok) return { ...existing, latestVersion: entry.version }
    }

    const versionDir = path.join(this.root, 'versions', entry.id, entry.version)
    await mkdir(path.dirname(versionDir), { recursive: true, mode: 0o700 })
    const staging = await mkdtemp(path.join(path.dirname(versionDir), '.staging-'))
    try {
      const installed = await this.materialize(entry, staging, versionDir)
      await rm(versionDir, { recursive: true, force: true })
      await rename(staging, versionDir)
      this.installed = [...this.installed.filter((item) => item.id !== entry.id), installed]
      await this.saveInstalled()
      return installed
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  async update(id: string): Promise<AcpInstalledAgent> {
    await this.load()
    if (!this.installed.some((item) => item.id === id)) {
      throw new Rejection('acp-agent-not-installed', `${id} 尚未安装`)
    }
    return this.install(id)
  }

  async uninstall(id: string): Promise<void> {
    await this.load()
    this.installed = this.installed.filter((item) => item.id !== id)
    await this.saveInstalled()
    await rm(path.join(this.root, 'versions', id), { recursive: true, force: true })
  }

  async launchCommand(id: string): Promise<AgentCommand> {
    const agent = await this.getInstalled(id)
    if (!agent) throw new Rejection('acp-agent-not-installed', `${id} 尚未安装`)
    return { command: agent.command, args: agent.args }
  }

  createDriver(id: string, name: string, stageId: string, options: ChatStageOptions): AcpDriver {
    return new AcpDriver(standardAcpDialect(name, id), stageId, options)
  }

  private async materialize(entry: RawRegistryAgent, stagingDir: string, finalDir: string): Promise<AcpInstalledAgent> {
    const binary = this.platformKey ? entry.distribution.binary?.[this.platformKey] : undefined
    if (binary) {
      return this.installBinary(entry, binary, stagingDir, finalDir)
    }
    if (entry.distribution.npx) {
      return this.installNpx(entry, entry.distribution.npx, stagingDir, finalDir)
    }
    if (entry.distribution.uvx) {
      return this.installUvx(entry, entry.distribution.uvx, finalDir)
    }
    throw new Rejection('acp-unsupported-platform', `${entry.name} 不支持当前平台 ${this.platformKey ?? process.platform}`)
  }

  private async installBinary(
    entry: RawRegistryAgent,
    target: AcpBinaryPlatformTarget,
    stagingDir: string,
    finalDir: string
  ): Promise<AcpInstalledAgent> {
    const response = await fetch(target.archive, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Rejection('acp-download-failed', `下载 ${entry.id} 失败: HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Rejection('acp-download-failed', '安装包体积超出限制')
    if (target.sha256) {
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest.toLowerCase() !== target.sha256.toLowerCase()) {
        throw new Rejection('acp-checksum-mismatch', `${entry.id} 安装包 SHA-256 校验失败`)
      }
    }

    const archivePath = path.join(stagingDir, 'archive.tar.gz')
    const extractDir = path.join(stagingDir, 'dist')
    await mkdir(extractDir, { recursive: true, mode: 0o700 })
    await writeFile(archivePath, bytes)
    await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir])
    await rm(archivePath, { force: true })

    const finalExtractDir = path.join(finalDir, 'dist')
    const stagedCommand = path.resolve(extractDir, target.cmd)
    if (!insideDirectory(extractDir, stagedCommand)) {
      throw new Rejection('acp-invalid-command', '可执行文件路径不能超出插件目录')
    }
    const stat = await lstat(stagedCommand).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
      throw new Rejection('acp-invalid-command', `解压后未找到有效可执行文件: ${target.cmd}`)
    }
    const realExtract = await realpath(extractDir)
    const realCmd = await realpath(stagedCommand)
    if (!insideDirectory(realExtract, realCmd)) {
      throw new Rejection('acp-invalid-command', '可执行文件越界')
    }
    const command = path.join(finalExtractDir, path.relative(extractDir, stagedCommand))
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      distributionKind: 'binary',
      command,
      args: target.args,
      installDir: finalDir,
      installedAt: this.now(),
      latestVersion: entry.version
    }
  }

  private async installNpx(
    entry: RawRegistryAgent,
    pkg: AcpPackageDistribution,
    stagingDir: string,
    finalDir: string
  ): Promise<AcpInstalledAgent> {
    if (!EXACT_NPM_PKG.test(pkg.package)) {
      throw new Rejection('acp-invalid-package', `npx 包名必须锁定精确版本: ${pkg.package}`)
    }
    const prefixDir = path.join(stagingDir, 'npm')
    await mkdir(prefixDir, { recursive: true, mode: 0o700 })
    await execFileAsync('npm', ['install', '--prefix', prefixDir, '--no-save', '--ignore-scripts', pkg.package], {
      timeout: 180_000
    })
    const binName = packageBinName(pkg.package)
    const stagedBin = path.join(prefixDir, 'node_modules', '.bin', process.platform === 'win32' ? `${binName}.cmd` : binName)
    await access(stagedBin, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    const finalBin = path.join(finalDir, 'npm', 'node_modules', '.bin', path.basename(stagedBin))
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      distributionKind: 'npx',
      command: finalBin,
      args: pkg.args,
      installDir: finalDir,
      installedAt: this.now(),
      latestVersion: entry.version
    }
  }

  private async installUvx(
    entry: RawRegistryAgent,
    pkg: AcpPackageDistribution,
    finalDir: string
  ): Promise<AcpInstalledAgent> {
    if (!EXACT_UV_PKG.test(pkg.package)) {
      throw new Rejection('acp-invalid-package', `uvx 包名必须锁定精确版本: ${pkg.package}`)
    }
    await mkdir(finalDir, { recursive: true, mode: 0o700 })
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      distributionKind: 'uvx',
      command: 'uvx',
      args: ['--from', pkg.package, packageBinName(pkg.package), ...pkg.args],
      installDir: finalDir,
      installedAt: this.now(),
      latestVersion: entry.version
    }
  }
}

function packageBinName(spec: string): string {
  if (spec.startsWith('@')) {
    const slash = spec.indexOf('/')
    const at = spec.lastIndexOf('@')
    return at > slash ? spec.slice(slash + 1, at) : spec.slice(slash + 1)
  }
  const split = spec.search(/[@=]/)
  return split > 0 ? spec.slice(0, split) : spec
}
