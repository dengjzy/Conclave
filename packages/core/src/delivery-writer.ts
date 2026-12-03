import { createHash, randomUUID } from 'node:crypto'
import { link, open, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { DeliveryReceipt, type DeliveryRecord } from '@conclave/protocol'
import { z } from 'zod'
import { Rejection } from './rejection'

export function deliveryPayload(record: DeliveryRecord) {
  const { body, materials, matterId, publication, target, idempotencyKey, correlationId } = record
  return { body, materials, matterId, publication, kind: target.kind, destination: target.name, account: target.account,
    idempotencyKey, metadata: { correlationId } }
}

export async function writeArchive(record: DeliveryRecord, directory: string): Promise<DeliveryReceipt> {
  const root = await realpath(directory)
  const dest = path.join(root, record.idempotencyKey + '.json')
  const temp = path.join(root, '.' + randomUUID() + '.tmp')
  const content = JSON.stringify(deliveryPayload(record), null, 2) + '\n'
  const fd = await open(temp, 'wx', 0o600)
  try {
    await fd.writeFile(content, 'utf8')
    await fd.sync()
    await fd.close()
    await link(temp, dest)
    return { archivePath: dest, externalId: createHash('sha256').update(content).digest('hex') }
  } finally {
    await fd.close().catch(() => {})
    await unlink(temp).catch(() => {})
  }
}

async function receiptBody(response: Response): Promise<DeliveryReceipt> {
  const reader = response.body?.getReader()
  if (!reader) return {}
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 65536) return {}
      chunks.push(value)
    }
    if (!size) return {}
    const json: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const object = z.object({ url: z.unknown().optional(), receiptUrl: z.unknown().optional(),
      commitSha: z.unknown().optional(), externalId: z.unknown().optional(), id: z.unknown().optional() }).parse(json)
    const externalId = object.externalId ?? object.id
    return DeliveryReceipt.parse({ url: object.receiptUrl ?? object.url, commitSha: object.commitSha,
      externalId: typeof externalId === 'number' ? String(externalId) : externalId })
  } catch {
    return {}
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function writeWebhook(record: DeliveryRecord, url: string) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': record.idempotencyKey,
      'X-Conclave-Correlation-Id': record.correlationId },
    body: JSON.stringify(deliveryPayload(record))
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Rejection('delivery-http-' + response.status)
  }
  const receipt = await receiptBody(response)
  const location = response.headers.get('location')
  if (!receipt.url && location && URL.canParse(location, url)) {
    const found = DeliveryReceipt.safeParse({ url: new URL(location, url).href })
    if (found.success) receipt.url = found.data.url
  }
  return { receipt, acceptedOnly: response.status === 202 }
}
