import { readFile } from 'node:fs/promises'
import { NodeRunResult, SpaceId, type NodeRunInput } from '@conclave/protocol'
import { z } from 'zod'

function nodeUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.search || url.hash) return false
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
    return url.protocol === 'https:' || (url.protocol === 'http:' && loopback)
  } catch {
    return false
  }
}

const RemoteNode = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).refine((id) => id !== 'local'),
  label: z.string().trim().min(1).max(100),
  url: z.string().max(2048).refine(nodeUrl).transform((value) => new URL(value).href.replace(/\/+$/, '')),
  token: z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/),
  spaces: z.array(SpaceId).max(1000)
})
export type RemoteNode = z.infer<typeof RemoteNode>
const NodeConfiguration = z.object({
  nodes: z.array(RemoteNode).max(100).refine((entries) => new Set(entries.map((node) => node.id)).size === entries.length)
})

export async function readCapabilityNodes(file: string): Promise<RemoteNode[]> {
  try {
    return NodeConfiguration.parse(JSON.parse(await readFile(file, 'utf8'))).nodes
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    // The validator's input can contain credentials. Keep diagnostics free of their values.
    throw new Error('Invalid workbench-nodes.json. Check node IDs, addresses, tokens and allowed spaces.')
  }
}

export async function contactCapabilityNode(node: RemoteNode, id: string, signal: AbortSignal, audioBase64?: string): Promise<NodeRunResult | null> {
  const response = await fetch(`${node.url}/runs/${id}`, {
    method: audioBase64 === undefined ? 'GET' : 'PUT',
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    headers: { authorization: `Bearer ${node.token}`, 'content-type': 'application/json' },
    body: audioBase64 === undefined ? undefined : JSON.stringify({ capability: 'audio.transcribe.v1', audioBase64 } satisfies NodeRunInput)
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404 && audioBase64 === undefined) return null
    if (response.status < 500 && response.status !== 408 && response.status !== 429) {
      return { status: 'failed', error: `执行节点拒绝此次转写请求（HTTP ${response.status}）。` }
    }
    throw new Error(`Node returned HTTP ${response.status}`)
  }
  // A valid transcript can contain 512 segments of 4,000 JSON-escaped UTF-16 code units.
  const limit = 16 * 1024 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty node response')
  let length = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) return { status: 'failed', error: '执行节点返回的结果超出大小限制。' }
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  try {
    return NodeRunResult.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } catch {
    return { status: 'failed', error: '执行节点返回的结果不符合转写协议。' }
  }
}
