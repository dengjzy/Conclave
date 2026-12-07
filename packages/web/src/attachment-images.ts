import { t } from './i18n'
import { useEffect, useState } from 'react'
import { ATTACHMENT_CHUNK_BYTES, IMAGE_MIME_TYPES, MAX_ATTACHMENT_BYTES, MAX_IMAGE_NAME_LENGTH, RpcError, type ChatImage, type RpcConnection, type RpcParams, type TaskImage } from '@conclave/protocol'
import { base64ToBytes, bytesToBase64 } from './base64'
import { perform, useCore } from './core-store'
import { ImageCache } from './image-cache'

export type AttachmentScope = Pick<RpcParams<'attachments.stat'>, 'nodeId' | 'spaceId'>

async function attachmentBlob(rpc: RpcConnection, id: string, scope: AttachmentScope): Promise<Blob> {
  const info = await rpc.call('attachments.stat', { id, ...scope })
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (let offset = 0; offset < info.size; offset += ATTACHMENT_CHUNK_BYTES) {
    const length = Math.min(ATTACHMENT_CHUNK_BYTES, info.size - offset)
    parts.push(base64ToBytes((await rpc.call('attachments.read', { id, offset, length, ...scope })).data))
  }
  return new Blob(parts, { type: info.mime })
}

async function loadImage(key: string): Promise<string | null> {
  const { rpc } = useCore.getState()
  if (!rpc) return null
  const [id = '', nodeId, spaceId] = key.split('\0')
  return URL.createObjectURL(await attachmentBlob(rpc, id, { nodeId: nodeId || undefined, spaceId: spaceId || undefined }))
}
const cache = new ImageCache(loadImage, (url) => URL.revokeObjectURL(url))

export function useImageUrl(id: string, { nodeId, spaceId }: AttachmentScope = {}): string | null {
  const key = id ? [id, nodeId, spaceId].join('\0') : ''
  const [result, setResult] = useState<{ key: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!key) return
    const handle = cache.acquire(key)
    let live = true
    void handle.url.then((url) => {
      if (live) {
        setResult({ key, url })
      }
    })
    return () => {
      live = false
      handle.release()
    }
  }, [key])
  return result?.key === key ? result.url : null
}

async function clipboardPng(url: string): Promise<Blob> {
  const source = await (await fetch(url)).blob()
  if (source.type === 'image/png') return source
  const bitmap = await createImageBitmap(source)
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('cannot create an image canvas')
    context.drawImage(bitmap, 0, 0)
    return await canvas.convertToBlob({ type: 'image/png' })
  } finally {
    bitmap.close()
  }
}

// System clipboards reliably accept PNG. Start the write during the click's user activation and
// let ClipboardItem wait for loading and conversion of JPEG, GIF or WebP images.
export function copyImageToClipboard(url: string): Promise<void> {
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': clipboardPng(url) })])
}

// Only image files count; text or HTML on the clipboard alongside them is left alone.
export function imageFilesOf(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((file) => IMAGE_MIME_TYPES.some((type) => type === file.type))
}

// A pasted screenshot is called "image.png"; the image's number says more than that.
function nameOf(file: File): string {
  const base = file.name.replace(/\.[^.]+$/, '')
  return base === 'image' ? '' : base.slice(0, MAX_IMAGE_NAME_LENGTH)
}

async function uploadImage(rpc: RpcConnection, file: Blob) {
  const { uploadId } = await rpc.call('attachments.begin', { size: file.size })
  for (let offset = 0; offset < file.size; offset += ATTACHMENT_CHUNK_BYTES) {
    const bytes = new Uint8Array(await file.slice(offset, offset + ATTACHMENT_CHUNK_BYTES).arrayBuffer())
    await rpc.call('attachments.append', { uploadId, offset, data: bytesToBase64(bytes) })
  }
  return rpc.call('attachments.commit', { uploadId })
}

export async function localizeChatImages(images: readonly ChatImage[], scope: AttachmentScope): Promise<readonly ChatImage[] | null> {
  if (!scope.nodeId || scope.nodeId === 'local' || images.length === 0) return images
  return perform(async rpc => {
    const local: ChatImage[] = []
    for (const image of images) {
      try {
        await rpc.call('attachments.stat', { id: image.id })
        local.push(image)
      } catch (error) {
        if (!(error instanceof RpcError) || error.reason !== 'attachment-not-found') throw error
        const { id, width, height } = await uploadImage(rpc, await attachmentBlob(rpc, image.id, scope))
        local.push({ id, width, height })
      }
    }
    return local
  })
}

export async function uploadImageFiles(files: readonly File[]): Promise<TaskImage[]> {
  const uploaded: TaskImage[] = []
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      useCore.setState({ error: t('attachmentImages.exceeds10mbAndWasNotAdded', { value1: file.name }) })
      continue
    }
    const info = await perform(rpc => uploadImage(rpc, file))
    if (info) {
      uploaded.push({ id: info.id, name: nameOf(file), width: info.width, height: info.height })
    }
  }
  return uploaded
}
