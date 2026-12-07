import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { extractFeedItems } from './feed.mjs'
import { HttpError, httpUrl, isObject, postJson, readJson } from './http.mjs'
import { absoluteDirectory, makeChildDirectory } from './paths.mjs'

export const DEFAULT_CONCLAVE_URL = 'http://127.0.0.1:43551'

function text(value, name, max, required = false) {
  if (value == null && !required) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      value.includes('\0') || !value.isWellFormed()) {
    throw new HttpError(400, `${name} must be a non-empty string of at most ${max} characters`)
  }
  return value.trim()
}

export function normalizeWebhookEvent(payload, routing = {}) {
  if (!isObject(payload)) throw new HttpError(400, 'Intake payload must be an object')
  const source = text(routing.source ?? payload.source ?? 'webhook', 'source', 80)
  const title = text(payload.title, 'title', 500, true)
  const body = payload.body ?? ''
  if (typeof body !== 'string') throw new HttpError(400, 'body must be a string')
  const url = payload.url == null ? undefined : httpUrl(payload.url, 'url').href
  let externalId = text(payload.externalId, 'externalId', 600)
  if (externalId === undefined) {
    const id = Number.isSafeInteger(payload.id) ? String(payload.id) : text(payload.id, 'id', 500)
    const fallback = () => createHash('sha256').update(JSON.stringify([title, body, url])).digest('hex')
    externalId = `${source}:${id ?? fallback()}`
  }
  const dir = Object.hasOwn(routing, 'dir') ? routing.dir : payload.dir
  const nodeId = text(routing.nodeId ?? payload.nodeId ?? 'local', 'nodeId', 200)
  const agent = text(routing.agent ?? payload.agent, 'agent', 200)
  const autoStart = routing.autoStart ?? payload.autoStart ?? false
  if (dir != null && (typeof dir !== 'string' || !isAbsolute(dir) || dir.includes('\0'))) {
    throw new HttpError(400, 'dir must be an absolute directory')
  }
  if (typeof autoStart !== 'boolean') throw new HttpError(400, 'autoStart must be a boolean')
  return {
    source, externalId, title, body, url, dir, nodeId, agent, autoStart,
    origin: `bridge://${encodeURIComponent(source)}/${encodeURIComponent(externalId)}`,
  }
}

export function normalizeGitHubIssue(payload, routing = {}) {
  if (!isObject(payload)) throw new HttpError(400, 'GitHub payload must be an object')
  const issue = payload.issue ?? payload
  if (!isObject(issue)) throw new HttpError(400, 'GitHub issue must be an object')
  const url = issue.html_url
  const issuePath = typeof url === 'string' && URL.canParse(url) ? new URL(url).pathname : ''
  const repoUrl = issue.repository_url
  const repoPath = typeof repoUrl === 'string' && URL.canParse(repoUrl) ? new URL(repoUrl).pathname : ''
  const repo = payload.repository?.full_name ?? issue.repository?.full_name ??
    /^\/([^/]+\/[^/]+)\/issues\/\d+\/?$/.exec(issuePath)?.[1] ??
    /\/repos\/([^/]+\/[^/]+)\/?$/.exec(repoPath)?.[1]
  const issueNumber = issue.number
  const issueRef = typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) &&
    Number.isSafeInteger(issueNumber) && issueNumber > 0 ? `${repo.toLowerCase()}#${issueNumber}` : null
  let issueKey = issueRef
  if (!issueKey) {
    const id = issue.node_id ?? issue.id
    issueKey = Number.isSafeInteger(id) ? String(id) : text(id, 'GitHub issue ID', 500, true)
  }
  const intake = normalizeWebhookEvent({
    title: issue.title,
    body: issue.body,
    url,
    externalId: `github:${issueKey}`,
  }, { source: 'github', ...routing })
  if (issueRef) intake.origin = `bridge://github/${issueRef}`
  return intake
}

export function parseFeedItems(xml, { source = 'rss', ...routing } = {}) {
  if (typeof xml !== 'string') throw new TypeError('Feed must be an XML string')
  return extractFeedItems(xml).filter(({ title }) => title).map(({ id, url, title, body }) =>
    normalizeWebhookEvent({ title, body, url, externalId: id ?? url }, { ...routing, source }))
}

function yaml(value) {
  return JSON.stringify(value ?? null).replace(/[\x7f-\x9f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function markdown(event) {
  const { title, origin, externalId, url, agent, body } = event
  const fields = Object.entries({ title, origin, externalId, url, agent })
  return `---\n${fields.map(([key, value]) => `${key}: ${yaml(value)}`).join('\n')}\n---\n\n${body}\n`
}

function entryName(title, externalId) {
  const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-|-$/g, '')
  const digest = createHash('sha256').update(externalId).digest('hex').slice(0, 24)
  return `${slug || 'entry'}-${digest}.md`
}

export async function submitIntake(event, { store, conclaveUrl = DEFAULT_CONCLAVE_URL, conclaveToken }) {
  const url = httpUrl(conclaveUrl, 'conclaveUrl')
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/lines`
  url.search = url.hash = ''
  if (!event.dir) throw new HttpError(400, 'dir is required')
  const { externalId, source, title, nodeId, agent, autoStart } = event
  const name = entryName(title, externalId)
  const entryFile = `.conclave/inbox/${name}`
  if (!store.claimIntake(externalId, source, title, entryFile)) {
    return { duplicate: true, item: store.getIntake(externalId) }
  }

  let lineId
  try {
    const dir = await absoluteDirectory(event.dir, 'Intake workspace')
    const conclave = await makeChildDirectory(dir, '.conclave')
    const inbox = await makeChildDirectory(conclave, 'inbox')
    await writeFile(join(inbox, name), markdown(event), { flag: 'wx', mode: 0o600 })
    const response = await postJson(url, {
      nodeId, dir: event.dir, title, entryFile,
      origin: { source: event.origin, externalId, url: event.url },
      agent, permissionMode: 'ask', autoStart,
    }, { token: conclaveToken })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Conclave Entry returned HTTP ${response.status}`)
    }
    const line = await readJson(response.body ?? [], 502)
    lineId = line?.lineId ?? line?.id ?? line?.line?.id ?? line?.conversation?.id
    if (typeof lineId !== 'string' || !lineId.trim()) throw new Error('Conclave Entry did not return a Line ID')
  } catch (error) {
    store.finishIntake(externalId, 'failed', null, error.message)
    return { duplicate: false, item: store.getIntake(externalId) }
  }
  store.finishIntake(externalId, 'created', lineId)
  return { duplicate: false, item: store.getIntake(externalId) }
}
