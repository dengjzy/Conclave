import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { prepareConfig } from './config.mjs'
import { normalizeGitHubIssue, normalizeWebhookEvent, submitIntake } from './entry.mjs'
import { dispatchExit } from './exit.mjs'
import { HttpError, isObject, MAX_JSON_BYTES, readJson } from './http.mjs'

export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_PORT = 43600

function authenticate(request, token) {
  const header = request.headers.authorization
  const supplied = typeof header === 'string' && /^Bearer ([\x21-\x7e]+)$/i.exec(header)?.[1]
  const hash = (value) => createHash('sha256').update(value).digest()
  if (!token || !supplied || !timingSafeEqual(hash(token), hash(supplied))) {
    throw new HttpError(401, 'Bearer token required')
  }
}

function send(response, status, json) {
  const body = JSON.stringify(json)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(status === 401 && { 'WWW-Authenticate': 'Bearer' }),
    ...(status === 413 && { Connection: 'close' }),
  })
  response.end(body)
}

function requestJson(request) {
  if (Number(request.headers['content-length']) > MAX_JSON_BYTES) {
    throw new HttpError(413, 'JSON body exceeds 1 MiB')
  }
  return readJson(request.iterator({ destroyOnReturn: false }))
}

export function createBridgeServer({ store, config = {} }) {
  if (!store) throw new Error('A Bridge store is required')
  const { token, connectors, conclaveUrl, conclaveToken, exitTargets, workspaceRoots } = prepareConfig(config)
  return createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (request, response) => {
    try {
      const path = request.url.split('?')[0]
      const method = request.method
      if (method === 'GET' && path === '/health') return send(response, 200, { ok: true })

      const intakeRoute = /^\/hooks\/intake\/([a-zA-Z0-9._-]+)$/.exec(path)
      if (method === 'POST' && intakeRoute) {
        const connector = connectors.get(intakeRoute[1])
        if (!connector) throw new HttpError(404, 'Intake connector not found')
        authenticate(request, connector.token)
        const payload = await requestJson(request)
        if (!isObject(payload)) throw new HttpError(400, 'Intake payload must be an object')
        const { kind, routing } = connector
        const { title, body, url, id, externalId } = payload
        const event = kind === 'github' ? normalizeGitHubIssue(payload, routing) :
          normalizeWebhookEvent({ title, body, url, id, externalId }, routing)
        const result = await submitIntake(event, { store, conclaveUrl, conclaveToken })
        const { status } = result.item
        return send(response, status === 'failed' ? 502 : status === 'pending' ? 202 : result.duplicate ? 200 : 201, result)
      }

      if (method === 'POST' && path === '/hooks/conclave/exit') {
        authenticate(request, token)
        if (exitTargets.length === 0) throw new HttpError(503, 'No Exit targets configured')
        const payload = await requestJson(request)
        const deliveries = await dispatchExit(payload, { store, targets: exitTargets, workspaceRoots })
        const statuses = deliveries.map(({ receipt }) => receipt.status)
        const status = statuses.includes('failed') ? 502 : statuses.includes('pending') ? 202 : 200
        return send(response, status, { deliveries })
      }

      if (method === 'GET' && (path === '/api/receipts' || path === '/api/intake')) {
        authenticate(request, token)
        return path === '/api/receipts' ? send(response, 200, { receipts: store.listReceipts() }) :
          send(response, 200, { intake: store.listIntake() })
      }
      throw new HttpError(404, 'Not found')
    } catch (error) {
      if (response.destroyed) return
      if (error instanceof HttpError) return send(response, error.status, { error: error.message })
      send(response, 500, { error: 'Bridge could not complete the request' })
    }
  })
}
