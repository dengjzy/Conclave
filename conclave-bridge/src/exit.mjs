import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HttpError, httpUrl, isObject, postJson } from './http.mjs'
import { absoluteDirectory, isWithin, localArtifact } from './paths.mjs'

export function validateExit(payload) {
  if (!isObject(payload) || !['line.completed', 'line.exit'].includes(payload.event) ||
      typeof payload.lineId !== 'string' || !payload.lineId.trim() || payload.lineId.length > 300 ||
      !payload.lineId.isWellFormed() || payload.lineId.includes('\0')) {
    throw new HttpError(400, 'Exit requires a line.completed or line.exit event and a Line ID')
  }
  for (const field of ['origin', 'location', 'artifacts']) {
    if (payload[field] != null && !isObject(payload[field])) throw new HttpError(400, `${field} must be an object`)
  }
  const commit = payload.location?.commits?.to
  const validVersion = (value) => typeof value === 'string' && value.trim() &&
    value.length <= 300 && value.isWellFormed() && !value.includes('\0')
  if (commit != null && commit !== '') {
    if (!validVersion(commit)) throw new HttpError(400, 'location.commits.to must be a commit string')
    return commit
  }
  if (validVersion(payload.timestamp) || Number.isFinite(payload.timestamp)) return payload.timestamp
  throw new HttpError(400, 'Exit requires location.commits.to or a stable timestamp')
}

async function forwardWebhook(target, payload, key) {
  const response = await postJson(target.url, payload, { token: target.token, key })
  await response.body?.cancel()
  let url = target.url
  const location = response.headers.get('Location')
  if (response.ok && location && URL.canParse(location, target.url)) {
    const resolved = new URL(location, target.url)
    if (['http:', 'https:'].includes(resolved.protocol) && !resolved.username && !resolved.password) url = resolved.href
  }
  return { ok: response.ok, url: response.ok ? url : null, result: { httpStatus: response.status } }
}

function runCommand(target, payload) {
  return new Promise((resolve) => {
    const [program, ...args] = target.argv
    const child = spawn(program, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })
    const chunks = []
    const limit = 64 * 1024
    let size = 0
    let truncated = false
    let error
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
    }, 15_000)
    timer.unref()
    child.stdout.on('data', (chunk) => {
      const take = Math.min(chunk.length, limit - size)
      if (take > 0) chunks.push(chunk.subarray(0, take))
      size += take
      if (take < chunk.length) truncated = true
    })
    child.once('error', (failure) => { error = failure.message })
    child.stdin.on('error', (failure) => {
      if (failure.code !== 'EPIPE') error ??= failure.message
    })
    child.once('close', (exitCode, signal) => {
      clearTimeout(timer)
      resolve({
        ok: exitCode === 0 && !error && !timedOut,
        url: null,
        result: { exitCode, signal, stdout: Buffer.concat(chunks, size).toString('utf8'), truncated, timedOut, error },
      })
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

async function copyTree(source, destination) {
  const metadata = await lstat(source)
  if (metadata.isFile()) {
    await copyFile(source, destination, constants.COPYFILE_EXCL)
  } else if (metadata.isDirectory()) {
    await mkdir(destination, { mode: 0o700 })
    for (const name of await readdir(source)) await copyTree(join(source, name), join(destination, name))
  } else {
    throw new Error('Archive only supports regular files and directories (no symlinks)')
  }
}

async function archiveArtifacts(target, workspaceRoots, payload, key) {
  const workspace = await absoluteDirectory(payload.location?.dir, 'Exit workspace')
  const roots = await Promise.all(workspaceRoots.map((root) => absoluteDirectory(root, 'Allowed workspace root')))
  if (!roots.some((root) => isWithin(root, workspace))) throw new Error('Exit workspace is outside the allowed roots')
  const { lineIndex, outputsDir } = payload.artifacts ?? {}
  if (lineIndex == null && outputsDir == null) throw new Error('Exit provides no artifacts to archive')
  const index = lineIndex == null ? null : await localArtifact(workspace, lineIndex)
  const outputs = outputsDir == null ? null : await localArtifact(workspace, outputsDir)
  if (index && !(await lstat(index)).isFile()) throw new Error('lineIndex must be a regular file')
  if (outputs && !(await lstat(outputs)).isDirectory()) throw new Error('outputsDir must be a directory')

  const configuredRoot = resolve(target.root)
  if (outputs && isWithin(outputs, configuredRoot)) throw new Error('Archive root must be outside outputsDir')
  await mkdir(configuredRoot, { recursive: true, mode: 0o700 })
  const root = await realpath(configuredRoot)
  if (outputs && isWithin(await realpath(outputs), root)) throw new Error('Archive root must be outside outputsDir')
  const staging = await mkdtemp(join(root, `.${key}-`))
  const destination = join(root, key)
  try {
    if (index) await copyTree(index, join(staging, 'line-index.md'))
    if (outputs) await copyTree(outputs, join(staging, 'outputs'))
    await rename(staging, destination)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
  return { ok: true, url: pathToFileURL(destination).href, result: { archived: true } }
}

export async function dispatchExit(payload, { store, targets, workspaceRoots = [] }) {
  const version = validateExit(payload)
  const origin = typeof payload.origin?.source === 'string' ? payload.origin.source : null
  return Promise.all(targets.map(async (target) => {
    const key = createHash('sha256').update(payload.lineId + target.id + version).digest('hex')
    if (!store.claimDelivery(key, payload.lineId, origin, target.id, payload)) {
      return { duplicate: true, receipt: store.getDelivery(key) }
    }
    let delivery
    try {
      if (target.kind === 'webhook') delivery = await forwardWebhook(target, payload, key)
      else if (target.kind === 'command') delivery = await runCommand(target, payload)
      else if (target.kind === 'archive') delivery = await archiveArtifacts(target, workspaceRoots, payload, key)
      else throw new Error('Unknown exit target kind')
    } catch (error) {
      delivery = { ok: false, url: null, result: { error: error.message } }
    }
    store.finishDelivery(key, delivery.ok ? 'delivered' : 'failed', delivery.url, delivery.result)
    return { duplicate: false, receipt: store.getDelivery(key) }
  }))
}
