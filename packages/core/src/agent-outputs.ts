import path from 'node:path'
import type { ChatItem, Conversation, WorkflowStepSpec } from '@conclave/protocol'
import { PeerSend } from '@conclave/protocol'
import { readAuthorizedFile } from './artifact-file'
import { sha256, snapshot } from './node-transport'
import type { MeshOutput } from './node-mesh'
import { Rejection } from './rejection'

export async function agentOutputs(
  home: string,
  chat: Conversation,
  ref: string,
  items: ChatItem[],
  outputs: WorkflowStepSpec['outputs']
): Promise<MeshOutput[]> {
  if (!outputs.length) return []
  const start = items.findIndex((i) => i.id === 'u:' + ref)
  const end = items.findIndex((i) => i.id === 'turn:' + ref)
  const response = items.slice(start + 1, end).findLast((i) => i.kind === 'assistant')
  if (start < 0 || end < 0 || response?.kind !== 'assistant') throw new Rejection('missing-step-output')
  let content: unknown
  try {
    content = JSON.parse(response.text)
  } catch {
    content = null
  }
  const manifest = PeerSend.pick({ outputs: true }).strict().safeParse(content)
  const results: MeshOutput[] = []
  for (const output of outputs) {
    const published = manifest.success ? manifest.data.outputs.filter((o) => o.outputName === output.name) : []
    const entry = published[0]
    let bytes: Buffer
    if (entry) {
      if (published.length !== 1 || entry.kind !== output.kind) throw new Rejection('artifact-output-kind-mismatch')
      bytes = await readAuthorizedFile(entry.path, [chat.workspacePath, ...chat.projectPaths])
    } else {
      const text =
        output.kind === 'report' ||
        output.kind === 'transcript' ||
        output.kind === 'diff_summary' ||
        (output.kind === 'json' && content !== null)
      if (manifest.success || outputs.length !== 1 || !text) throw new Rejection('missing-step-output', output.name)
      bytes = Buffer.from(response.text)
    }
    const digest = sha256(bytes)
    const uriOrPath = await snapshot(path.join(home, 'staging'), bytes, digest)
    results.push({ kind: output.kind, outputName: output.name, title: entry?.title ?? output.name, uriOrPath, digest })
  }
  return results
}
