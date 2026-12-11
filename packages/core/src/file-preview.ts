import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { FilePreviewRequest } from '@conclave/protocol'
import { Rejection } from './rejection'

export type RemoteFilePreview = (
  input: FilePreviewRequest, method: 'GET' | 'HEAD', signal: AbortSignal, federated: boolean
) => Promise<Response>

export const previewErrorStatus: Readonly<Record<string, number>> = {
  'invalid-path': 400, 'not-found': 404, 'too-large': 413,
  'node-not-found': 404, 'node-not-core': 404, 'node-not-in-space': 403, 'nested-node-federation': 403,
  'node-offline': 503, 'node-credential-unavailable': 503,
  'node-preview-unavailable': 501, 'node-protocol-incompatible': 502
}

async function* previewBody(body: AsyncIterable<Uint8Array>, size: number) {
  let remaining = size
  for await (const chunk of body) {
    remaining -= chunk.byteLength
    if (remaining < 0) throw new Rejection('node-preview-failed')
    yield chunk
  }
  if (remaining !== 0) throw new Rejection('node-preview-failed')
}

export async function openFilePreview(
  input: FilePreviewRequest, method: 'GET' | 'HEAD', limit: number, fetchRemote: () => Promise<Response>
) {
  if (input.nodeId && input.nodeId !== 'local') {
    // The owner validates its native path. Preserve Windows drive and UNC paths on a POSIX viewer.
    if (!(path.posix.isAbsolute(input.path) || path.win32.isAbsolute(input.path))) throw new Rejection('invalid-path')
    const response = await fetchRemote()
    if (response.status === 400) throw new Rejection('invalid-path')
    if (response.status === 404) throw new Rejection('not-found')
    if (response.status === 413) throw new Rejection('too-large')
    // Some older servers serve the workbench HTML for an unknown URL. Only previews are sandboxed.
    const sandboxed = response.headers.get('content-security-policy')?.split(';').some(directive => directive.trim() === 'sandbox')
    const length = response.headers.get('content-length')
    const size = Number(length)
    // Core supplies a byte count for both GET and HEAD. Encoded bodies would make it unreliable.
    if (response.status !== 200 || !sandboxed || !length || !/^\d+$/.test(length) || !Number.isSafeInteger(size) ||
      (response.headers.get('content-encoding') ?? 'identity') !== 'identity' || (method === 'GET' && !response.body)) {
      throw new Rejection('node-preview-failed')
    }
    if (size > limit) throw new Rejection('too-large')
    return { size, body: method === 'GET' && response.body ? previewBody(response.body, size) : null }
  }
  if (!path.isAbsolute(input.path)) throw new Rejection('invalid-path')
  const file = path.resolve(input.path)
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new Rejection('not-found')
  if (info.size > limit) throw new Rejection('too-large')
  return {
    size: info.size,
    body: method === 'GET' && info.size ? createReadStream(file, { end: info.size - 1 }) : null
  }
}
