import { mkdir, mkdtemp, rm, lstat } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { rcompare } from 'semver'
import { z } from 'zod'
import { PluginInfo, PluginManifest, PluginVersion, type PluginInstallSource, RecommendedPlugin } from '@conclave/protocol'
import { readJsonIfExists, writePrivateJson } from '@conclave/protocol/node'
import { renameWhenFree } from './patient-rename'
import { packagePath, readManifest, stagePlugin } from './plugin-package'
import { PluginProcess } from './plugin-process'
import { Rejection } from './rejection'
import type { SourceProvider } from './source-provider'
import type { SourceService } from './source-service'
import type { SourceConfigStore } from './source-config'
import recommended from './plugins-recommended.json' with { type: 'json' }

const Installed = z.object({ manifest: PluginManifest, enabled: z.boolean(), versions: z.array(PluginVersion), origin: PluginInfo.shape.origin })
type Installed = z.infer<typeof Installed>
const Registry = z.object({ version: z.literal(1), plugins: z.array(Installed), owners: z.record(z.string(), z.string()) })
type Registry = z.infer<typeof Registry>
type Loaded = { manifest: PluginManifest; process: PluginProcess | null; providers: SourceProvider[] }

export class PluginService {
  private registry: Registry = { version: 1, plugins: [], owners: { jira: 'builtin', github: 'conclave.github' } }
  private readonly loaded = new Map<string, Loaded>()
  private readonly problems = new Map<string, string>()
  private pending: Promise<unknown> = Promise.resolve()
  private closing = false
  private readonly catalog = recommended.map((entry) => RecommendedPlugin.parse(entry))

  constructor(
    private readonly root: string,
    private readonly conclaveVersion: string,
    private readonly sources: SourceService,
    private readonly config: SourceConfigStore,
    private readonly builtins: readonly SourceProvider[],
    private readonly changed: (plugins: PluginInfo[]) => void = () => {}
  ) {}

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const raw = await readJsonIfExists(this.pointer)
    if (raw !== undefined) this.registry = Registry.parse(raw)
    for (const record of this.registry.plugins) {
      if (!record.enabled) continue
      try {
        const candidate = await this.prepare(path.join(this.root, record.manifest.id, record.manifest.version))
        if (!isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变')
        this.loaded.set(record.manifest.id, candidate)
      } catch (error) { this.problems.set(record.manifest.id, this.message(error)) }
    }
    this.publish([])
  }

  recommended(): RecommendedPlugin[] {
    return this.catalog.map((entry) => ({ ...entry }))
  }

  installRecommended(id: string): Promise<PluginInfo> {
    return this.serialize(async () => {
      const entry = this.recommendation(id)
      if (this.registry.plugins.some((record) => record.manifest.id === id)) return this.info(id)
      return this.installInner({ kind: 'github', repository: entry.repository }, id)
    })
  }

  private recommendation(id: string): RecommendedPlugin {
    const entry = this.catalog.find((entry) => entry.id === id)
    if (!entry) throw new Error('这个插件不在推荐列表中')
    return entry
  }

  list(): PluginInfo[] {
    return this.registry.plugins.map((record) => ({
      id: record.manifest.id, version: record.manifest.version, sources: record.manifest.contributes.sources,
      workbench: record.manifest.contributes.workbench ?? null,
      ...(record.manifest.contributes.workbenchExtension ? { workbenchExtension: record.manifest.contributes.workbenchExtension } : {}),
      enabled: record.enabled, versions: [...record.versions].sort(rcompare), origin: record.origin,
      problem: this.problems.get(record.manifest.id) ?? null
    }))
  }

  install(source: PluginInstallSource): Promise<PluginInfo> {
    return this.serialize(() => this.installInner(source))
  }

  update(id: string): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      const origin = record.origin.kind === 'bundled'
        ? { kind: 'github' as const, repository: this.recommendation(id).repository }
        : record.origin
      const source = origin.kind === 'github' ? { ...origin, tag: undefined } : origin
      const allowOverwrite = origin.kind === 'local' || origin.kind === 'git'
      return this.installInner(source, id, source, allowOverwrite)
    })
  }

  reload(id: string): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      if (record.origin.kind === 'bundled' || record.origin.kind === 'github') {
        const origin = record.origin.kind === 'bundled'
          ? { kind: 'github' as const, repository: this.recommendation(id).repository }
          : { ...record.origin, tag: undefined }
        return this.installInner(origin, id, origin, true)
      }
      return this.installInner(record.origin, id, record.origin, true)
    })
  }

  setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      const candidate = enabled ? await this.prepare(path.join(this.root, id, record.manifest.version)) : undefined
      if (candidate && !isDeepStrictEqual(candidate.manifest, record.manifest)) throw new Error('已安装插件的 manifest 发生改变，请安装新的版本')
      await this.activate({ ...record, enabled }, candidate)
      return this.info(id)
    })
  }

  rollback(id: string, version: string): Promise<PluginInfo> {
    return this.serialize(async () => {
      const record = this.record(id)
      if (!record.versions.includes(version)) throw new Error('没有保留这个版本')
      const candidate = await this.prepare(path.join(this.root, id, version))
      if (candidate.manifest.id !== id || candidate.manifest.version !== version) throw new Error('版本目录与 manifest 不匹配')
      await this.activate({ ...record, manifest: candidate.manifest }, record.enabled ? candidate : undefined, candidate)
      return this.info(id)
    })
  }

  uninstall(id: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.record(id)
      const ids = record.manifest.contributes.sources.map((source) => source.id)
      await this.sources.pause(ids)
      try {
        const next = { ...this.registry, plugins: this.registry.plugins.filter((plugin) => plugin.manifest.id !== id) }
        await writePrivateJson(this.pointer, next)
        this.registry = next
        this.loaded.get(id)?.process?.stop()
        this.loaded.delete(id)
        this.problems.delete(id)
      } finally { this.publish(ids) }
      // Source settings, credentials and imported tasks intentionally survive uninstall.
      await rm(path.join(this.root, id), { recursive: true, force: true })
    })
  }

  async close(): Promise<void> {
    this.closing = true
    for (const plugin of this.loaded.values()) plugin.process?.stop()
    await this.pending.catch(() => {})
    for (const plugin of this.loaded.values()) plugin.process?.stop()
  }

  private get pointer(): string { return path.join(this.root, 'active.json') }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(() => {
      if (this.closing) throw new Error('插件服务正在关闭')
      return run()
    }).catch((error: unknown) => { throw new Rejection('plugin-failed', this.message(error)) })
    this.pending = next.catch(() => {})
    return next
  }

  private async installInner(
    source: PluginInstallSource,
    expectedId?: string,
    origin: Installed['origin'] = source,
    allowOverwrite = false
  ): Promise<PluginInfo> {
    const staging = await mkdtemp(path.join(this.root, '.install-'))
    let installedPath: string | undefined
    let installedVersion: { id: string; version: string } | undefined
    let backupPath: string | undefined
    try {
      await stagePlugin(source, staging)
      const manifest = await readManifest(staging, this.conclaveVersion)
      if (expectedId && manifest.id !== expectedId) throw new Error('更新包的插件 ID 不匹配')
      this.checkOwners(manifest)
      const current = this.registry.plugins.find((entry) => entry.manifest.id === manifest.id)
      if (expectedId && !allowOverwrite && current && rcompare(manifest.version, current.manifest.version) > 0) throw new Error('发布版本早于当前版本，请使用版本切换回退')
      const replacingSameVersion = Boolean(current?.versions.includes(manifest.version))
      if (replacingSameVersion && !allowOverwrite) {
        if (expectedId && current?.manifest.version === manifest.version) return this.info(manifest.id)
        throw new Error('这个版本已经安装，请选择切换版本')
      }
      const preview = await this.prepare(staging)
      try {
        await this.validateSettings(preview)
      } finally {
        preview.process?.stop()
      }
      const directory = path.join(this.root, manifest.id)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const destination = path.join(directory, manifest.version)
      // Stop running process before replacing its version directory in place.
      if (replacingSameVersion && current?.manifest.version === manifest.version) {
        this.loaded.get(manifest.id)?.process?.stop()
      }
      try {
        const existing = await lstat(destination)
        if (!existing.isDirectory()) throw new Error('版本目录无效')
        if (replacingSameVersion) {
          backupPath = path.join(directory, `.backup-${manifest.version}-${Date.now()}`)
          await renameWhenFree(destination, backupPath)
        } else {
          await rm(destination, { recursive: true })
        }
      }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
      await renameWhenFree(staging, destination)
      installedPath = destination
      installedVersion = { id: manifest.id, version: manifest.version }
      const candidate = await this.prepare(destination)
      try {
        const versions = current?.versions.includes(manifest.version)
          ? [...current.versions]
          : [...(current?.versions ?? []), manifest.version]
        const record: Installed = { manifest, enabled: current?.enabled ?? true, versions, origin }
        await this.activate(record, record.enabled ? candidate : undefined, candidate)
        if (!record.enabled) candidate.process?.stop()
      } catch (error) {
        candidate.process?.stop()
        throw error
      }
      if (backupPath) {
        await rm(backupPath, { recursive: true, force: true })
        backupPath = undefined
      }
      return this.info(manifest.id)
    } finally {
      await rm(staging, { recursive: true, force: true })
      if (backupPath) {
        if (installedPath) await rm(installedPath, { recursive: true, force: true })
        const destination = installedVersion ? path.join(this.root, installedVersion.id, installedVersion.version) : undefined
        if (destination) await renameWhenFree(backupPath, destination).catch(() => {})
      } else {
        const installed = installedVersion
        const retained = installed && this.registry.plugins.some((record) => record.manifest.id === installed.id && record.versions.includes(installed.version))
        if (installedPath && !retained) await rm(installedPath, { recursive: true, force: true })
      }
    }
  }

  private async prepare(directory: string): Promise<Loaded> {
    const manifest = await readManifest(directory, this.conclaveVersion)
    this.checkOwners(manifest)
    if (!manifest.entry) return { manifest, process: null, providers: [] }
    const process = new PluginProcess(manifest, packagePath(directory, manifest.entry.main))
    return { manifest, process, providers: await process.providers() }
  }

  private checkOwners(manifest: PluginManifest): void {
    for (const source of manifest.contributes.sources) {
      const owner = this.registry.owners[source.id]
      const migratingJira = source.id === 'jira' && owner === 'builtin' && manifest.id === 'conclave.jira'
      const designatedBuiltin =
        this.builtins.some((provider) => provider.id === source.id) &&
        (manifest.id === `conclave.${source.id}` || owner === manifest.id)
      if (
        (owner && owner !== manifest.id && !migratingJira) ||
        (this.builtins.some((provider) => provider.id === source.id) && !designatedBuiltin)
      ) {
        throw new Error(`来源 ${source.id} 已被占用`)
      }
    }
    const old = this.registry.plugins.find((record) => record.manifest.id === manifest.id)
    if (old && !isDeepStrictEqual(old.manifest.contributes.sources.map((source) => source.id).sort(), manifest.contributes.sources.map((source) => source.id).sort())) throw new Error('首版不支持更新时增删来源 ID')
  }

  private async validateSettings(candidate: Loaded): Promise<void> {
    for (const provider of candidate.providers) {
      const defaults = Object.fromEntries(provider.settings.flatMap((field) => field.default === undefined ? [] : [[field.key, field.default]]))
      for (const saved of this.config.list().filter((entry) => entry.provider === provider.id)) {
        const values = { ...defaults, ...saved.settings }
        for (const field of provider.settings) if (field.required && !values[field.key]) throw new Error(`新版本需要设置 ${field.label}，请先配置`)
        const normalized = await provider.normalizeSettings(values)
        if (!isDeepStrictEqual(normalized, values)) throw new Error('新版本会改变已有设置，首版只支持兼容更新')
      }
    }
  }

  private async activate(record: Installed, candidate?: Loaded, checked: Loaded | undefined = candidate): Promise<void> {
    const id = record.manifest.id
    const ids = record.manifest.contributes.sources.map((source) => source.id)
    await this.sources.pause(ids)
    try {
      if (checked) await this.validateSettings(checked)
      const next: Registry = {
        version: 1,
        plugins: [...this.registry.plugins.filter((entry) => entry.manifest.id !== id), record],
        owners: { ...this.registry.owners, ...Object.fromEntries(ids.map((source) => [source, id])) }
      }
      await writePrivateJson(this.pointer, next)
      this.registry = next
      this.loaded.get(id)?.process?.stop()
      if (candidate) this.loaded.set(id, candidate)
      else this.loaded.delete(id)
      this.problems.delete(id)
    } finally { this.publish(ids) }
  }

  private publish(ids: readonly string[]): void {
    const loadedProviders = [...this.loaded.values()].flatMap((plugin) => plugin.providers)
    const loadedIds = new Set(loadedProviders.map((provider) => provider.id))
    this.sources.replaceProviders(
      [...this.builtins.filter((provider) => !loadedIds.has(provider.id)), ...loadedProviders],
      ids
    )
    this.changed(this.list())
  }

  private record(id: string): Installed {
    const record = this.registry.plugins.find((entry) => entry.manifest.id === id)
    if (!record) throw new Error('插件未安装')
    return record
  }

  private info(id: string): PluginInfo {
    const info = this.list().find((entry) => entry.id === id)
    if (!info) throw new Error('插件未安装')
    return info
  }

  private message(error: unknown): string { return error instanceof Error ? error.message : String(error) }
}
