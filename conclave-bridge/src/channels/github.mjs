import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError } from '../http.mjs'

export function verifyGithubWebhook(secret, signature, body) {
  const match = typeof signature === 'string' && /^sha256=([a-fA-F0-9]{64})$/.exec(signature)
  if (
    !secret ||
    !match ||
    !timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(match[1], 'hex'))
  ) {
    throw new HttpError(401, 'Invalid GitHub signature')
  }
}
