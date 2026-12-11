import { createHash, timingSafeEqual } from 'node:crypto'
import { HttpError } from '../http.mjs'

export function matchSecret(secret, supplied) {
  if (typeof supplied !== 'string' || !secret) return false
  const digest = (value) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(secret), digest(supplied))
}

export async function postMessage(url, payload, token, transport = fetch) {
  const response = await transport(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(payload),
  }).catch(() => {
    throw new HttpError(502, 'Channel API unavailable')
  })
  if (!response.ok) throw new HttpError(502, `Channel API returned HTTP ${response.status}`)
  return response.json()
}
