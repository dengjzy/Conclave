import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path'
import { HttpError } from './http.mjs'
import { isWithin, localArtifact, makeChildDirectory } from './paths.mjs'

const slugPattern = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,100}$/u
const digest = text => createHash('sha256').update(text).digest('hex')
const queue = new Map()
const maxDocBytes = 1024 * 1024

export function topicSlug(value) {
  if (typeof value !== 'string' || !slugPattern.test(value) || value.includes('..')) throw new HttpError(400, 'Invalid topic name')
  return value
}

function validPath(name) {
  if (['MEMORY.md', 'understanding.md'].includes(name)) return name
  const match = /^(?:topics|lines|archive\/lines)\/([^/]+)\.md$/.exec(name)
  if (!match) throw new HttpError(400, 'Unknown Vault document')
  topicSlug(match[1])
  return name
}

function serial(root, operation) {
  const running = (queue.get(root) ?? Promise.resolve()).catch(() => {}).then(operation)
  queue.set(root, running)
  const release = () => { if (queue.get(root) === running) queue.delete(root) }
  running.then(release, release)
  return running
}

function absolute(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || path.split(/[/\\]/).includes('..')) {
    throw new HttpError(400, 'Vault requires an absolute directory without traversal')
  }
  return path
}

async function safeDirectory(path) {
  const base = parse(path).root
  let dir = base
  for (const part of [...relative(base, path).split(sep).filter(Boolean), null]) {
    try {
      const marker = join(dir, '.git')
      const entry = await lstat(marker)
      if (entry.isDirectory()) await lstat(join(marker, 'HEAD'))
      throw new HttpError(403, 'Vault must be outside Git checkouts')
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (part !== null) dir = await makeChildDirectory(dir, part)
  }
  return dir
}

async function checkedFile(root, name) {
  validPath(name)
  try {
    const file = await localArtifact(root, name)
    if (!(await lstat(file)).isFile()) throw new HttpError(403, 'Vault document must be a regular file')
    return file
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new HttpError(403, 'Vault document is inaccessible or contains a symlink')
  }
}

async function readDocument(root, name) {
  const file = await checkedFile(root, name)
  if (!file) return null
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxDocBytes) throw new HttpError(413, 'Vault document exceeds the read limit')
    const content = await handle.readFile('utf8')
    return { path: name, content, revision: digest(content) }
  } finally { await handle.close() }
}

async function writeDocument(root, name, content) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > maxDocBytes) throw new HttpError(413, 'Vault document exceeds 1 MiB')
  await checkedFile(root, name)
  const parent = dirname(name)
  const dir = parent === '.' ? root : await localArtifact(root, parent)
  const file = join(dir, basename(name))
  const scratch = join(dir, '.' + randomUUID() + '.tmp')
  const handle = await open(scratch, 'wx', 0o600)
  try {
    await handle.writeFile(content)
    await handle.sync()
    await handle.close()
    await rename(scratch, file)
  } finally {
    await handle.close()
    await unlink(scratch).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  return { path: name, content, revision: digest(content) }
}

async function appendOnce(root, name, heading, key, text) {
  const original = (await readDocument(root, name))?.content ?? ('# ' + heading + '\n')
  const marker = '<!-- ccb:' + digest(key) + ' -->'
  if (!original.includes(marker)) await writeDocument(root, name, original.trimEnd() + '\n\n' + marker + '\n' + text.trim() + '\n')
}

export function createVault({ vaultDir, vaultRoots = [], workspaceRoots = [], memoryToken }) {
  const roots = [absolute(vaultDir), ...vaultRoots.map(absolute)]
  function location(project) {
    const root = absolute(project.vault_dir ?? join(vaultDir, project.vault_slug ?? project.id))
    if (!roots.some(base => isWithin(base, root))) throw new HttpError(403, 'Vault directory is outside configured Vault roots')
    if (isWithin(root, project.project_dir) || isWithin(project.project_dir, root) || workspaceRoots.some(dir => isWithin(root, dir))) {
      throw new HttpError(403, 'Vault and code workspace must be separate directories')
    }
    return root
  }
  async function ready(project) {
    const root = await safeDirectory(location(project))
    for (const dir of ['topics', 'lines', 'archive']) await makeChildDirectory(root, dir)
    await makeChildDirectory(join(root, 'archive'), 'lines')
    for (const [name, title] of [['MEMORY.md', 'Memory'], ['understanding.md', 'Understanding']]) {
      if (!await checkedFile(root, name)) {
        const handle = await open(join(root, name), 'ax', 0o600).catch(error => { if (error.code !== 'EEXIST') throw error })
        if (handle) {
          try { await handle.writeFile('# ' + title + '\n') } finally { await handle.close() }
        }
      }
    }
    return root
  }
  async function snapshot(project) {
    const root = await ready(project)
    const names = ['MEMORY.md', 'understanding.md']
    for (const dir of ['topics', 'lines', 'archive/lines']) {
      for (const entry of await readdir(await localArtifact(root, dir), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.md') && slugPattern.test(entry.name.slice(0, -3))) names.push(dir + '/' + entry.name)
      }
    }
    return { root, files: (await Promise.all(names.sort().map(name => readDocument(root, name)))).filter(Boolean),
      settings: { vaultDir: project.vault_dir, autoDistill: Boolean(project.auto_distill) } }
  }
  async function memory(project, input, token) {
    if (!memoryToken || typeof token !== 'string' || !timingSafeEqual(Buffer.from(digest(token)), Buffer.from(digest(memoryToken)))) {
      throw new HttpError(403, 'Vault memory edit authorization required')
    }
    const root = await ready(project)
    return serial(root, async () => {
      const previous = await readDocument(root, 'MEMORY.md')
      if (previous.revision !== input?.expectedRevision) throw new HttpError(409, 'Memory has changed. Reload its current revision.')
      return writeDocument(root, 'MEMORY.md', input.content)
    })
  }
  async function lineName(root, task) {
    const active = 'lines/' + topicSlug(task.id) + '.md'
    const archived = 'archive/' + active
    if (await checkedFile(root, archived)) return archived
    if (task.status === 'archived' && !await checkedFile(root, active)) return archived
    return active
  }
  async function accept(project, task, run, snapshot) {
    const root = await ready(project)
    return serial(root, async () => appendOnce(root, await lineName(root, task), task.title, 'accept:' + run.id,
      '## Accepted Line\n\n' + snapshot.content))
  }
  async function decision(project, task, eventId, answers) {
    const root = await ready(project)
    return serial(root, async () => {
      const name = await lineName(root, task)
      const file = await readDocument(root, name)
      const heading = file?.content.includes('\n## Decided by you\n') ? '' : '## Decided by you\n\n'
      await appendOnce(root, name, task.title, 'answer:' + eventId, heading + answers)
    })
  }
  async function distill(project, task, runId, topic, summary) {
    const root = await ready(project)
    const name = 'topics/' + topicSlug(topic) + '.md'
    return serial(root, async () => {
      const key = 'distill:' + runId
      const line = await lineName(root, task)
      await appendOnce(root, line, task.title, key, '## Accepted\n\n' + summary)
      await appendOnce(root, name, topic, key, '## ' + task.title + '\n\n' + summary + '\n\n[Line](../' + line + ')')
      await appendOnce(root, 'understanding.md', 'Understanding', key, '- [' + topic + '](' + name + ') · ' + task.title + '\n\n' + summary)
    })
  }
  async function archive(project, taskId) {
    const root = await ready(project)
    const name = 'lines/' + topicSlug(taskId) + '.md'
    return serial(root, async () => {
      const file = await checkedFile(root, name)
      if (file) {
        if (await checkedFile(root, 'archive/' + name)) throw new HttpError(409, 'Archived Line already exists')
        const dest = await localArtifact(root, 'archive/lines')
        await rename(file, join(dest, basename(file)))
      }
      const oldLink = '[Line](../' + name + ')'
      for (const entry of await readdir(await localArtifact(root, 'topics'), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md') || !slugPattern.test(entry.name.slice(0, -3))) continue
        const topic = await readDocument(root, 'topics/' + entry.name)
        if (topic?.content.includes(oldLink)) await writeDocument(root, topic.path, topic.content.replaceAll(oldLink, '[Line](../archive/' + name + ')'))
      }
    })
  }
  async function context(project) {
    const root = await ready(project)
    const [memory, understanding] = await Promise.all(['MEMORY.md', 'understanding.md'].map(name => readDocument(root, name)))
    return { root, memory: memory.content, understanding: understanding.content }
  }
  return { location, ready, snapshot, memory, context, decision, accept, distill, archive }
}
