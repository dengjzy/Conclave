import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { MAX_WORKBENCH_AUDIO_BYTES, NodeRunInput } from '@conclave/protocol'
import { CapabilityNodeError, type CapabilityNode } from './capability-node'

const maxBody = 4 * Math.ceil(MAX_WORKBENCH_AUDIO_BYTES / 3) + 512

async function readAudio(request: IncomingMessage): Promise<string> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    throw new CapabilityNodeError(415, 'Expected application/json')
  }
  const tooLarge = () => new CapabilityNodeError(413, 'Recording exceeds the request size limit')
  if (Number(request.headers['content-length']) > maxBody) throw tooLarge()
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > maxBody) throw tooLarge()
    parts.push(chunk)
  }
  try {
    return NodeRunInput.parse(JSON.parse(Buffer.concat(parts).toString('utf8'))).audioBase64
  } catch {
    throw new CapabilityNodeError(400, 'Expected audio.transcribe.v1 with a valid audioBase64 WAV')
  }
}

export function createCapabilityNodeServer(node: CapabilityNode, token: string) {
  if (!token.trim() || token.trim() !== token) throw new Error('Set CONCLAVE_NODE_TOKEN to a bearer secret')
  const expected = createHash('sha256').update(`Bearer ${token}`).digest()
  return createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('content-type', 'application/json')
    response.setHeader('cache-control', 'no-store')
    try {
      const actual = createHash('sha256').update(request.headers.authorization ?? '').digest()
      if (!timingSafeEqual(expected, actual)) throw new CapabilityNodeError(401, 'Unauthorized')
      const id = /^\/runs\/([0-9a-f-]+)$/i.exec(request.url ?? '')?.[1]
      if (!id) throw new CapabilityNodeError(404, 'Unknown endpoint')
      if (request.method !== 'GET' && request.method !== 'PUT') {
        response.setHeader('allow', 'GET, PUT')
        throw new CapabilityNodeError(405, 'Method not allowed')
      }
      const result = request.method === 'GET' ? await node.get(id) : await node.submit(id, await readAudio(request))
      response.statusCode = result.status === 'running' ? 202 : 200
      response.end(JSON.stringify(result))
    } catch (error) {
      response.statusCode = error instanceof CapabilityNodeError ? error.statusCode : 500
      response.setHeader('connection', 'close')
      response.end(JSON.stringify({ error: error instanceof CapabilityNodeError ? error.message : 'Node request failed' }))
    }
  })
}
