// Core owns the thin Line Entry, Context, and Exit contracts and their generic transports.
// External connectors, relays, and delivery ledgers live in conclave-bridge or user bridges.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { AgentKind, LineExitAction, LineOrigin, upgradeLegacyPermissionMode, type Conversation, type ConversationMessage, type LineEntryRequest, type LineEntryResult, type LineExitOutcome, type LineExitPayload, type TurnCheckpoint } from '@conclave/protocol'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import type { ConversationService } from './conversation-service'
import { git, gitOrNull } from './git-changes'
import { persistLineIndex, syncLineIndex, type LineIndexOptions, type LineWorkGit } from './line-index'

type LineEntryService = Pick<ConversationService, 'get' | 'listAll' | 'messages' | 'create' | 'submit'>
const pendingEntries = new WeakMap<LineEntryService, Map<string, Promise<LineEntryResult>>>()

export async function createLineEntry(
  input: LineEntryRequest,
  conversations: LineEntryService,
  defaultAgent: AgentKind = 'codex'
): Promise<LineEntryResult> {
  const externalId = input.origin?.externalId
  const create = async (): Promise<LineEntryResult> => {
    const found = externalId === undefined ? undefined : conversations.listAll()
      .find((conversation) => conversation.archivedAt == null && conversation.origin?.externalId === externalId)
    if (found) return { conversation: found, deduplicated: true }

    const text = input.prompt?.trim() ? input.prompt : input.entryFile?.trim() ? input.entryFile : undefined
    const agent = input.agent ?? defaultAgent
    const permissionMode = input.permissionMode && !input.clientBypass ? upgradeLegacyPermissionMode(agent, input.permissionMode) : input.permissionMode
    const allowBypass = permissionMode === 'bypass' ? true : undefined
    const draft = await conversations.create(agent, [input.dir], allowBypass, {
      title: input.title, origin: input.origin, spaceId: input.spaceId, permissionMode,
      draftText: text, deferStart: true, lineEntry: true, model: input.model, effort: input.effort,
      worktree: input.worktree, branch: input.branch, referencePaths: input.referencePaths, peerCliEnabled: input.peerCliEnabled
    })
    const conversation = input.autoStart && text
      ? await conversations.submit(draft.id, { ref: randomUUID(), text })
      : draft
    const { branch } = await lineLocation(conversation)
    await syncLineIndex(conversations.get(conversation.id), conversations.messages(conversation.id), branch)
    return { conversation, deduplicated: false }
  }
  if (externalId === undefined) return create()
  const entries = pendingEntries.get(conversations) ?? new Map<string, Promise<LineEntryResult>>()
  pendingEntries.set(conversations, entries)
  const previous = entries.get(externalId)
  const next = previous ? previous.then(create, create) : create()
  entries.set(externalId, next)
  try {
    return await next
  } finally {
    if (entries.get(externalId) === next) entries.delete(externalId)
  }
}

const InboxMetadata = z.object({
  title: z.string().optional().catch(undefined),
  origin: z.union([LineOrigin, LineOrigin.shape.source]).optional().catch(undefined),
  agent: AgentKind.optional().catch(undefined)
})

function inboxMetadata(markdown: string): z.infer<typeof InboxMetadata> {
  const text = markdown.replace(/^\uFEFF/, '')
  if (!/^---[ \t]*\r?\n/.test(text)) return {}
  const frontMatter = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text)?.[1]
  if (!frontMatter) return {}
  try {
    const parsed = parseDocument(frontMatter)
    if (parsed.errors.length) return {}
    const metadata = InboxMetadata.safeParse(parsed.toJS({ maxAliasCount: 0 }))
    return metadata.success ? metadata.data : {}
  } catch {
    return {}
  }
}

export async function scanLineInbox(dir: string): Promise<LineEntryRequest[]> {
  const workspace = await realpath(dir).catch(() => null)
  if (!workspace) return []
  const root = path.join(workspace, '.conclave')
  const inbox = path.join(root, 'inbox')
  if (!(await lstat(root).catch(() => null))?.isDirectory() || !(await lstat(inbox).catch(() => null))?.isDirectory()) return []
  const files = await readdir(inbox, { withFileTypes: true }).catch(() => [])
  const entries: LineEntryRequest[] = []
  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!file.isFile() || path.extname(file.name) !== '.md') continue
    const markdown = await readFile(path.join(inbox, file.name), 'utf8').catch(() => null)
    if (markdown === null) continue
    const { title, origin, agent } = inboxMetadata(markdown)
    const entryFile = path.posix.join('.conclave', 'inbox', file.name)
    const externalId = 'line-inbox:' + createHash('sha256').update(path.join(workspace, entryFile)).digest('hex')
    entries.push({
      dir: workspace, title: title ?? path.basename(file.name, '.md'), entryFile, agent, autoStart: false,
      origin: typeof origin === 'object' ? { externalId, ...origin } : { source: origin ?? 'conclave://inbox', externalId }
    })
  }
  return entries
}

export async function loadExitActions(home: string): Promise<LineExitAction[]> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(home, 'exits.json'), 'utf8'))
    return z.object({ actions: z.array(LineExitAction) }).parse(raw).actions
  } catch {
    return []
  }
}

export async function lineLocation(conversation: Conversation, startCommit?: string | null): Promise<LineExitPayload['location']> {
  const dir = conversation.workspacePath
  const [branch, to] = path.isAbsolute(dir) ? await Promise.all([
    gitOrNull(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    gitOrNull(dir, ['rev-parse', '--verify', 'HEAD'])
  ]) : [null, null]
  let commits: LineExitPayload['location']['commits'] = null
  if (to) {
    const baseline = startCommit && /^[0-9a-f]{40,64}$/i.test(startCommit)
      ? await gitOrNull(dir, ['merge-base', startCommit, to]) : null
    const from = baseline ?? to
    const count = from === to ? 0 : Number(await gitOrNull(dir, ['rev-list', '--count', `${from}..${to}`]))
    commits = { from, to, count }
  }
  return { nodeId: conversation.nodeId ?? 'local', dir, branch, commits }
}

async function lineWorkGit(
  messages: readonly ConversationMessage[],
  checkpoints: readonly TurnCheckpoint[],
  startCommit: string | null
): Promise<Map<number, LineWorkGit>> {
  const turns = new Map(checkpoints.map((checkpoint) => [`${checkpoint.stageId}:${checkpoint.turnItemId}`, checkpoint]))
  const byRef = new Map(checkpoints.map((checkpoint) => [checkpoint.ref, checkpoint]))
  const work = new Map<number, LineWorkGit>()
  for (const message of messages) {
    if (!message.complete || message.role !== 'assistant') continue
    const ref = /^chat:(.+):assistant$/.exec(message.eventKey)?.[1]
    const checkpoint = ref && turns.get(`${message.stageId}:turn:${ref}`)
    if (!checkpoint) continue
    const from = (checkpoint.previousRef ? byRef.get(checkpoint.previousRef)?.commit : null) ?? startCommit
    const to = checkpoint.commit
    const args = from
      ? ['diff', '--no-ext-diff', '--name-only', '-z', '--relative', from, to, '--']
      : ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', to, '--']
    const files = await git(checkpoint.repoPath, args).catch(() => '')
    const changedFiles = files.split('\0').filter((file) => file && !/^\.conclave\/(?:lines|works)\//.test(file))
    work.set(message.sequence, { from, to, changedFiles })
  }
  return work
}

export async function conversationLineContext(
  conversations: Pick<ConversationService, 'get' | 'messages' | 'stageFacts' | 'checkpoints' | 'lineStartCommit'>,
  id: string
) {
  const conversation = conversations.get(id)
  const messages = conversations.messages(id)
  const startCommit = conversations.lineStartCommit(id)
  const models = new Map<string, string>()
  for (const stageId of new Set(messages.filter((message) => message.role === 'assistant' && message.complete).map((message) => message.stageId))) {
    const model = conversations.stageFacts(id, stageId)?.model
    if (model) models.set(stageId, model)
  }
  const [location, workGit] = await Promise.all([
    lineLocation(conversation, startCommit),
    lineWorkGit(messages, conversations.checkpoints(id), startCommit)
  ])
  return { conversation, messages, models, location, workGit }
}

const EXIT_TIMEOUT_MS = 30_000
const OUTPUT_LIMIT = 64 * 1024
const Receipt = z.object({ url: z.string() })

function receiptUrl(output: string, location?: string | null, base?: string): string | undefined {
  let value = output.trim()
  try {
    const parsed: unknown = JSON.parse(value)
    const receipt = Receipt.safeParse(parsed)
    value = receipt.success ? receipt.data.url : ''
  } catch {}
  if (!URL.canParse(value)) value = location && base && URL.canParse(location, base) ? new URL(location, base).href : ''
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
}

async function webhookOutput(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let output = ''
  try {
    while (output.length < OUTPUT_LIMIT) {
      const chunk = await reader.read()
      if (chunk.done) break
      output += decoder.decode(chunk.value, { stream: true })
    }
    return (output + decoder.decode()).slice(0, OUTPUT_LIMIT)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function postWebhook(
  action: Extract<LineExitAction, { kind: 'webhook' }>,
  payload: LineExitPayload,
  latestSequence: number,
  fetcher: typeof fetch
): Promise<LineExitOutcome> {
  const key = createHash('sha256').update(JSON.stringify([payload.lineId, action.id, payload.location.commits, latestSequence])).digest('hex')
  const protocol = new URL(action.url).protocol
  if (protocol !== 'http:' && protocol !== 'https:') return { actionId: action.id, ok: false, error: 'Webhook requires an HTTP or HTTPS URL' }
  const headers = new Headers({ 'Content-Type': 'application/json', 'Idempotency-Key': key })
  if (action.tokenEnv) {
    const token = process.env[action.tokenEnv]
    if (!token) return { actionId: action.id, ok: false, error: `Missing token environment variable ${action.tokenEnv}` }
    if (action.tokenHeader) {
      if (headers.has(action.tokenHeader)) return { actionId: action.id, ok: false, error: 'Token header conflicts with a required webhook header' }
      headers.set(action.tokenHeader, token)
    } else headers.set('Authorization', `Bearer ${token}`)
  }
  const response = await fetcher(action.url, {
    method: 'POST', headers, body: JSON.stringify(payload), redirect: 'manual', signal: AbortSignal.timeout(EXIT_TIMEOUT_MS)
  })
  const output = await webhookOutput(response)
  const url = receiptUrl(output, response.headers.get('location'), action.url)
  return {
    actionId: action.id, ok: response.ok, status: response.status, ...(output ? { output } : {}),
    ...(url ? { url } : {}), ...(!response.ok ? { error: `Webhook returned HTTP ${response.status}` } : {})
  }
}

function runCommand(action: Extract<LineExitAction, { kind: 'command' }>, payload: LineExitPayload): Promise<LineExitOutcome> {
  const [file, ...args] = action.command
  if (!file) return Promise.resolve({ actionId: action.id, ok: false, error: 'Missing command' })
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let output = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
      finish({ ok: false, error: 'Command timed out after 30 seconds' })
    }, EXIT_TIMEOUT_MS)
    const finish = (outcome: Omit<LineExitOutcome, 'actionId'>) => {
      clearTimeout(timer)
      resolve({ actionId: action.id, ...(output ? { output } : {}), ...outcome })
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output = (output + chunk).slice(0, OUTPUT_LIMIT) })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(0, OUTPUT_LIMIT) })
    child.stdin.on('error', () => {})
    child.once('error', (error) => finish({ ok: false, error: error.message }))
    child.once('close', (status, signal) => {
      const url = receiptUrl(output)
      finish({
        ok: status === 0, ...(status !== null ? { status } : {}), ...(url ? { url } : {}),
        ...(status !== 0 ? { error: stderr.trim() || (signal ? `Command ended with ${signal}` : `Command exited with status ${status}`) } : {})
      })
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

export async function runLineExit(
  action: LineExitAction,
  conversation: Conversation,
  messages: readonly ConversationMessage[],
  options: LineIndexOptions & { startCommit?: string | null; location?: LineExitPayload['location']; fetch?: typeof fetch } = {}
): Promise<LineExitOutcome> {
  try {
    const location = options.location ?? await lineLocation(conversation, options.startCommit)
    const { snapshot, persisted } = await persistLineIndex(conversation, messages, location.branch, options)
    if (!persisted) return { actionId: action.id, ok: false, error: 'Could not write the line index' }
    const artifact = (absolute: string) => path.relative(location.dir, absolute).split(path.sep).join('/')
    const payload: LineExitPayload = {
      event: 'line.exit', timestamp: Date.now(), lineId: conversation.id, origin: conversation.origin ?? null, location,
      artifacts: { lineIndex: artifact(snapshot.indexPath), outputsDir: artifact(snapshot.outputsDir) }
    }
    const latestSequence = messages.reduce((latest, message) => Math.max(latest, message.sequence), 0)
    return action.kind === 'webhook'
      ? await postWebhook(action, payload, latestSequence, options.fetch ?? fetch)
      : await runCommand(action, payload)
  } catch (error) {
    return { actionId: action.id, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
