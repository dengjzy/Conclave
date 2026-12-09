import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import { MAX_CONTEXT_RECEIPT_ITEMS, MAX_CONTEXT_RECEIPT_LABEL, RESERVED_MCP_SERVER_NAME, type AgentKind, type ContextReceipt, type ContextReceiptItem, type SkillRef } from '@conclave/protocol'
import { adapterOf } from './agents'
import type { SkillBundle } from './skill-bundle'

type Fingerprint = Pick<ContextReceiptItem, 'bytes' | 'sha256'>
type ByteSource = string | Uint8Array | Fingerprint
type NamedFile = { name: string; data?: ByteSource }

type ContextParts = {
  roleInstructions?: string | null
  peerCliInstructions?: string | null
  skills?: readonly (NamedFile & { supplied?: boolean })[]
  userMcp?: readonly string[]
  omittedUserMcp?: readonly string[]
  conclaveMcp?: boolean
  workspace: string
  extraDirs?: readonly string[]
  projectInstructions?: readonly NamedFile[]
}

function fingerprint(data?: ByteSource): Fingerprint {
  if (data === undefined) return { bytes: 0 }
  if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
    const { bytes, sha256 } = data
    return { bytes, ...(sha256 === undefined ? {} : { sha256 }) }
  }
  const bytes = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.byteLength
  return { bytes, sha256: createHash('sha256').update(data).digest('hex').slice(0, 12) }
}

function labelOf(name: string): string {
  const label = name.replace(/\p{Cc}/gu, '').trim() || '/'
  return label.length <= MAX_CONTEXT_RECEIPT_LABEL ? label : `${label.slice(0, MAX_CONTEXT_RECEIPT_LABEL - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

export function buildContextReceipt({ conversationId, stageId, agent, at = Date.now(), parts }: {
  conversationId: string; stageId: string; agent: AgentKind; at?: number; parts: ContextParts
}): ContextReceipt {
  const { capabilities, contextDelivery } = adapterOf(agent)
  const items: ContextReceiptItem[] = []
  function add(source: ContextReceiptItem['source'], label: string, delivery: ContextReceiptItem['delivery'], load: ContextReceiptItem['load'], data?: ByteSource) {
    if (items.length < MAX_CONTEXT_RECEIPT_ITEMS) items.push({ source, label: labelOf(label), delivery, load, ...fingerprint(data) })
  }
  const cwd = parts.workspace
  add('workspace', path.basename(cwd), 'file', 'delivered', cwd)
  const extraDelivery = contextDelivery?.extraDirs
  for (const dir of parts.extraDirs ?? []) add('extra-dir', path.basename(dir), extraDelivery ?? 'inline', extraDelivery ? 'delivered' : 'unverified', dir)
  const instructionLoad = contextDelivery?.instructionsAtLaunch ? 'delivered' : 'unverified'
  if (parts.roleInstructions) add('role-instructions', 'Role instructions', 'inline', instructionLoad, parts.roleInstructions)
  if (parts.peerCliInstructions) add('peer-cli', 'Peer CLI', 'inline', instructionLoad, parts.peerCliInstructions)
  for (const file of parts.projectInstructions ?? []) add('project-instructions', file.name, 'file', 'unverified', file.data)
  if (parts.conclaveMcp) {
    const supported = contextDelivery?.conclaveMcp !== false
    add('conclave-mcp', RESERVED_MCP_SERVER_NAME, supported ? 'mcp' : 'omitted', supported ? 'unverified' : 'omitted')
  }
  for (const name of new Set(parts.userMcp)) add('user-mcp', name, capabilities.userMcp ? 'mcp' : 'omitted', capabilities.userMcp ? 'unverified' : 'omitted')
  for (const name of new Set(parts.omittedUserMcp)) add('user-mcp', name, 'omitted', 'omitted')
  for (const skill of parts.skills ?? []) {
    const supplied = capabilities.skills && skill.supplied !== false
    add('skill', skill.name, supplied ? 'file' : 'omitted', supplied ? 'delivered' : 'omitted', skill.data)
  }
  return { conversationId, stageId, agent, at, items }
}

// The agent reads these independently. Inspect regular files only, and never retain their contents.
async function contextFileFingerprint(file: string): Promise<Fingerprint | null> {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile()) return null
      // Unusually large project files must not delay the launch indefinitely.
      if (info.size > 32 * 1024 * 1024) return { bytes: info.size }
      if (info.size === 0) return fingerprint('')
      const hash = createHash('sha256')
      let bytes = 0
      await new Promise<void>((resolve, reject) => {
        const stream = handle.createReadStream({ autoClose: false, start: 0, end: info.size - 1 })
        stream.on('data', (chunk: Buffer) => { bytes += chunk.byteLength; hash.update(chunk) })
        stream.once('end', resolve)
        stream.once('error', reject)
      })
      return { bytes, sha256: hash.digest('hex').slice(0, 12) }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null
    return stat(file).then(info => info.isFile() ? { bytes: info.size } : null, () => null)
  }
}

export async function collectContextFiles(workspace: string, bundle: Pick<SkillBundle, 'dir' | 'skills'> | null | undefined, omitted: readonly SkillRef[]) {
  const projectInstructions: NamedFile[] = []
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const data = await contextFileFingerprint(path.join(workspace, name))
    if (data) projectInstructions.push({ name, data })
  }
  const supplied = bundle?.skills ?? []
  const skills: (NamedFile & { supplied?: boolean })[] = []
  if (bundle) {
    for (const { skill: name } of supplied.slice(0, MAX_CONTEXT_RECEIPT_ITEMS)) {
      const data = await contextFileFingerprint(path.join(bundle.dir, 'skills', name, 'SKILL.md'))
      skills.push({ name, data: data ?? undefined })
    }
  }
  for (const name of new Set(omitted.map(ref => ref.skill))) {
    if (skills.length >= MAX_CONTEXT_RECEIPT_ITEMS) break
    if (!skills.some(skill => skill.name === name)) skills.push({ name, supplied: false })
  }
  return { projectInstructions, skills }
}
