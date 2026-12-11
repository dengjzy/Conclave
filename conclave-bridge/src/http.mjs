export const MAX_JSON_BYTES = 1024 * 1024

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function httpUrl(value, label) {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new HttpError(400, `${label} must be an HTTP(S) URL`)
  }
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new HttpError(400, `${label} must be an HTTP(S) URL without credentials`)
  }
  return url
}

export function postJson(url, payload, { token, key } = {}) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(key && { 'Idempotency-Key': key }),
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
}

export async function readBytes(chunks, oversizedStatus = 413) {
  const buffers = []
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > MAX_JSON_BYTES) throw new HttpError(oversizedStatus, 'JSON body exceeds 1 MiB')
    buffers.push(chunk)
  }
  return Buffer.concat(buffers, size)
}

export function decodeJson(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new HttpError(400, 'Invalid JSON body')
  }
}

export async function readJson(chunks, oversizedStatus = 413) {
  return decodeJson(await readBytes(chunks, oversizedStatus))
}
