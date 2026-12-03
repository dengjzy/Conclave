import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { AppFile, AppHealth, ExternalAppSpec, RpcParsedParams } from '@conclave/protocol'
import type { WorkflowCatalog } from './workflow-catalog'
import { Rejection } from './rejection'

const detail = z.object({
  status: z.string().optional(), queue: z.number().int().nonnegative().optional(), queue_running: z.array(z.unknown()).optional(),
  queue_pending: z.array(z.unknown()).optional(), vram: z.union([z.string().max(120), z.number()]).optional(),
  devices: z.array(z.object({ vram_free: z.number().optional(), vram_total: z.number().optional() })).optional()
})
export async function probeApp(url: string): Promise<AppHealth> {
  const checkedAt = Date.now()
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: 'error' })
    if (!response.ok) { await response.body?.cancel(); return { status: 'offline', checkedAt } }
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (reader && size <= 65536) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size <= 65536) chunks.push(value)
    }
    await reader?.cancel()
    const body = Buffer.concat(chunks).toString()
    let metadata: z.infer<typeof detail> = {}
    try { metadata = detail.safeParse(JSON.parse(body)).data ?? {} } catch { /* A GUI's health route can return plain text. */ }
    const queue = metadata.queue ?? (metadata.queue_pending || metadata.queue_running ? (metadata.queue_pending?.length ?? 0) + (metadata.queue_running?.length ?? 0) : undefined)
    const device = metadata.devices?.[0]
    const vram = metadata.vram ?? (device?.vram_free !== undefined ? (device.vram_free / 2 ** 30).toFixed(1) + ' GiB free' : undefined)
    return { status: metadata.status === 'offline' ? 'offline' : metadata.status === 'busy' || (queue ?? 0) > 0 ? 'busy' : 'ready',
      checkedAt, queue, vram: vram === undefined ? undefined : String(vram) }
  } catch { return { status: 'offline', checkedAt } }
}

const media = /\.(?:png|jpg|jpeg|webp|gif|mp4|mov|webm|wav|mp3|ogg|flac|srt|vtt|json)$/i
function contains(root: string, file: string) {
  const rel = path.relative(root, file)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

async function* files(root: string, directory: string, depth = 0): AsyncGenerator<string> {
  if (!contains(root, await realpath(directory))) return
  for await (const entry of await opendir(directory)) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const child = path.join(directory, entry.name)
    if (entry.isDirectory() && depth < 12) yield* files(root, child, depth + 1)
    else if (entry.isFile() && media.test(entry.name)) yield child
  }
}

export class AppDirectoryScanner {
  private readonly cache = new Map<string, { stamp: string; file: AppFile }>()

  constructor(private readonly catalog: WorkflowCatalog) {}

  resource(spaceId: string, directory: NonNullable<ExternalAppSpec['watchDirectory']>, nodeId = 'local') {
    const resource = this.catalog.resource(directory.resourceId)
    this.catalog.requireSpace(spaceId)
    if (resource.nodeId !== nodeId || (resource.spaceId !== null && resource.spaceId !== spaceId) ||
      resource.kind !== 'directory' || !path.isAbsolute(resource.uriOrPath)) throw new Rejection('app-watch-directory-unavailable')
    return resource
  }

  async scan({ spaceId, directory, after }: RpcParsedParams<'externalApps.scanDirectory'>) {
    const resource = this.resource(spaceId, directory)
    const root = await realpath(resource.uriOrPath)
    const base = await realpath(path.join(root, directory.relativePath))
    if (!contains(root, base)) throw new Rejection('app-watch-outside-directory')
    const entries: string[] = []
    for await (const file of files(root, base)) {
      const relative = path.relative(root, file).split(path.sep).join('/')
      if (!after || relative > after) entries.push(relative)
    }
    entries.sort()
    const page = entries.slice(0, 32)
    const result: AppFile[] = []
    for (const relativePath of page) {
      try {
        const file = await this.inspect(root, relativePath)
        if (file) result.push(file)
      } catch { /* A writer may rename or remove the file while scanning. */ }
    }
    return { files: result, next: entries.length > 32 ? page.at(-1) ?? null : null }
  }

  private async inspect(root: string, relativePath: string): Promise<AppFile | undefined> {
    const name = path.join(root, relativePath)
    const canonical = await realpath(name)
    if (!contains(root, canonical) || canonical !== name) return
    const stat = await lstat(canonical, { bigint: true })
    if (!stat.isFile()) return
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
    const prior = this.cache.get(name)
    if (prior?.stamp === stamp && prior.file.relativePath === relativePath) return prior.file
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
    try {
      const before = await handle.stat({ bigint: true })
      if (!before.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) return
      if (process.platform === 'linux' && !contains(root, await realpath('/proc/self/fd/' + handle.fd))) return
      const image = /\.(png|jpe?g|webp)$/i.exec(relativePath)?.[1]?.toLowerCase()
      const preview = image && stat.size <= 65536n
      const hash = createHash('sha256')
      const chunks: Buffer[] = []
      const buffer = Buffer.allocUnsafe(128 * 1024)
      for (;;) {
        const { bytesRead } = await handle.read(buffer)
        if (!bytesRead) break
        const bytes = buffer.subarray(0, bytesRead)
        hash.update(bytes)
        if (preview) chunks.push(Buffer.from(bytes))
      }
      const end = await handle.stat({ bigint: true })
      if (before.size !== end.size || before.mtimeNs !== end.mtimeNs || before.ctimeNs !== end.ctimeNs) return
      const file: AppFile = { relativePath, size: Number(end.size), digest: hash.digest('hex'),
        ...(preview ? { thumbnail: 'data:image/' + (image === 'jpg' ? 'jpeg' : image) + ';base64,' + Buffer.concat(chunks).toString('base64') } : {}) }
      if (this.cache.size >= 2048) this.cache.delete(this.cache.keys().next().value ?? '')
      this.cache.set(name, { stamp, file })
      return file
    } finally { await handle.close() }
  }
}
