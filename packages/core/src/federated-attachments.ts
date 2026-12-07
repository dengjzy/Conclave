import { ATTACHMENT_CHUNK_BYTES, type AttachmentInfo, type RpcParsedParams } from '@conclave/protocol'
import type { AttachmentStore } from './attachment-store'
import { Rejection } from './rejection'

type AttachmentTarget = {
  begin(size: number): Promise<{ uploadId: string }>
  append(chunk: RpcParsedParams<'attachments.append'>): Promise<unknown>
  commit(uploadId: string): Promise<AttachmentInfo>
}

export async function forwardAttachments(store: AttachmentStore, ids: readonly string[], target: AttachmentTarget): Promise<string[]> {
  const images: AttachmentInfo[] = []
  for (const id of new Set(ids)) {
    const info = await store.info(id)
    if (!info || !await store.pathOf(id)) throw new Rejection('attachment-not-found', `no image ${id}`)
    images.push(info)
  }

  const mapped: string[] = []
  for (const { id, size } of images) {
    const { uploadId } = await target.begin(size)
    try {
      for (let offset = 0; offset < size; offset += ATTACHMENT_CHUNK_BYTES) {
        const length = Math.min(ATTACHMENT_CHUNK_BYTES, size - offset)
        const chunk = await store.read(id, offset, length)
        if (chunk.byteLength !== length) throw new Rejection('attachment-not-found', `no image ${id}`)
        await target.append({ uploadId, offset, data: Buffer.from(chunk).toString('base64') })
      }
    } catch (error) {
      // An incomplete commit frees the upload slot on the shared federation connection.
      void target.commit(uploadId).catch(() => {})
      throw error
    }
    mapped.push((await target.commit(uploadId)).id)
  }
  return mapped
}
