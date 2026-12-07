import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { stringify } from 'yaml'
import type { Conversation, ConversationMessage, LineIndexSnapshot } from '@conclave/protocol'

export type LineWorkGit = {
  from: string | null
  to: string
  changedFiles: string[]
}

export type LineIndexOptions = {
  models?: ReadonlyMap<string, string>
  workGit?: ReadonlyMap<number, LineWorkGit>
}

const pendingWrites = new Map<string, Promise<boolean>>()

function frontMatter(values: Record<string, unknown>): string {
  return `---\n${stringify(values, { lineWidth: 0 })}---\n`
}

function workSummary(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, ' ')).filter(Boolean)
  return lines.slice(0, 2).map((line) => {
    const chars = [...line]
    return `> ${chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : line}`
  }).join('\n')
}

async function ensureDirectory(dir: string): Promise<void> {
  try {
    await mkdir(dir, { mode: 0o700 })
  } catch (error) {
    if (!(await lstat(dir)).isDirectory()) throw error
  }
}

async function writeMarkdown(file: string, content: string): Promise<void> {
  if ((await lstat(file).catch(() => null))?.isFile() && await readFile(file, 'utf8') === content) return
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(content, 'utf8')
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

export async function persistLineIndex(
  conversation: Conversation,
  messages: readonly ConversationMessage[],
  branch: string | null = null,
  options: LineIndexOptions = {}
): Promise<{ snapshot: LineIndexSnapshot; persisted: boolean }> {
  const slug = /^[a-z0-9][a-z0-9-]*$/i.test(conversation.id)
    ? conversation.id : createHash('sha256').update(conversation.id).digest('hex')
  const workspace = conversation.workspacePath
  const root = path.join(workspace, '.conclave')
  const linesDir = path.join(root, 'lines')
  const indexPath = path.join(linesDir, `${slug}.md`)
  const worksDir = path.join(root, 'works', slug)
  const outputsDir = path.join(root, 'outputs', slug)
  const phase = conversation.initialMessage?.phase
  const status = conversation.archivedAt != null ? 'archived'
    : conversation.starting ? 'starting'
      : conversation.chat?.turn ?? (phase === 'sent' ? undefined : phase) ?? (messages.length || conversation.sessionId ? 'idle' : 'draft')
  const sections = [frontMatter({
    id: conversation.id, title: conversation.title, node: conversation.nodeId ?? 'local', branch,
    origin: conversation.origin ?? null, status
  })]
  const works: Array<{ file: string; content: string }> = []
  let asks = 0
  const latestStage = messages.reduce<ConversationMessage | undefined>((latest, message) =>
    !latest || message.sequence > latest.sequence ? message : latest, undefined)?.stageId
  for (const message of [...messages].sort((a, b) => a.sequence - b.sequence)) {
    if (message.role === 'user') {
      sections.push(`## Ask ${++asks}\n\n${message.text}\n`)
      continue
    }
    if (!message.complete) continue

    const number = works.length + 1
    const name = `work-${number}.md`
    const git = options.workGit?.get(message.sequence)
    const model = options.models
      ? options.models.get(message.stageId) ?? null
      : (message.stageId === latestStage && message.agent === conversation.agent ? conversation.chatOptions?.model : null) ?? null
    works.push({
      file: path.join(worksDir, name),
      content: `${frontMatter({
        timestamp: message.createdAt, agent: message.agent, model, ...(git ? { git } : {})
      })}\n# Work ${number}\n\n${message.text}\n`
    })
    const summary = workSummary(message.text)
    sections.push(`## Work ${number}\n\n${summary ? `${summary}\n\n` : ''}[Full work](../works/${slug}/${name})\n`)
  }

  const content = sections.join('\n')
  const snapshot = { slug, indexPath, worksDir, outputsDir, content, workCount: works.length }
  if (!path.isAbsolute(workspace) || conversation.workspaceReadOnly) return { snapshot, persisted: false }

  const previous = pendingWrites.get(indexPath) ?? Promise.resolve(false)
  const next = previous.then(async () => {
    if (!(await stat(workspace)).isDirectory()) return false
    for (const dir of [root, linesDir, path.dirname(worksDir), worksDir]) await ensureDirectory(dir)
    for (const work of works) await writeMarkdown(work.file, work.content)
    await writeMarkdown(indexPath, content)
    await ensureDirectory(path.dirname(outputsDir)).then(() => ensureDirectory(outputsDir)).catch(() => {})
    return true
  }).catch(() => false)
  pendingWrites.set(indexPath, next)
  const persisted = await next
  if (pendingWrites.get(indexPath) === next) pendingWrites.delete(indexPath)
  return { snapshot, persisted }
}

export async function syncLineIndex(
  conversation: Conversation,
  messages: readonly ConversationMessage[],
  branch?: string | null,
  options?: LineIndexOptions
): Promise<LineIndexSnapshot> {
  return (await persistLineIndex(conversation, messages, branch, options)).snapshot
}
