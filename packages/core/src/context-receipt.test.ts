import { createHash } from 'node:crypto'
import { ContextReceipt, MAX_CONTEXT_RECEIPT_LABEL } from '@conclave/protocol'
import { expect, it } from 'vitest'
import { buildContextReceipt } from './context-receipt'

const ids = { conversationId: 'conversation', stageId: 'stage', at: 1_700_000_000_000 }
const testSecret = 'DO_NOT_PERSIST_CONTEXT_SECRET_1873'
const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex').slice(0, 12)

it('fingerprints UTF-8 and file bytes and retains only receipt metadata', () => {
  const roleInstructions = `角色说明 🧪 ${testSecret}`
  const peerCliInstructions = `private peer instruction ${testSecret}`
  const skillBytes = Buffer.from(`This is skill content: ${testSecret}`)
  const projectBytes = Buffer.from(`This is the project instruction ${testSecret}`)
  // Parts may be built from richer launch objects; their extra fields must not be copied.
  const parts = {
    workspace: '/private/workspace', extraDirs: ['/private/dependency'], roleInstructions, peerCliInstructions,
    skills: [{ name: 'review', data: skillBytes, env: { API_TOKEN: testSecret } }],
    projectInstructions: [{ name: 'AGENTS.md', data: projectBytes }],
    userMcp: ['docs'], conclaveMcp: true,
    env: { SECRET: testSecret }, token: testSecret
  }
  const receipt = buildContextReceipt({ ...ids, agent: 'claude', parts })
  expect(ContextReceipt.parse(receipt)).toEqual(receipt)
  expect(receipt).toMatchObject(ids)
  expect(receipt.items).toEqual([
    { source: 'workspace', label: 'workspace', delivery: 'file', load: 'delivered', bytes: 18, sha256: digest(parts.workspace) },
    { source: 'extra-dir', label: 'dependency', delivery: 'inline', load: 'delivered', bytes: 19, sha256: digest('/private/dependency') },
    { source: 'role-instructions', label: 'Role instructions', delivery: 'inline', load: 'delivered', bytes: Buffer.byteLength(roleInstructions), sha256: digest(roleInstructions) },
    { source: 'peer-cli', label: 'Peer CLI', delivery: 'inline', load: 'delivered', bytes: Buffer.byteLength(peerCliInstructions), sha256: digest(peerCliInstructions) },
    { source: 'project-instructions', label: 'AGENTS.md', delivery: 'file', load: 'unverified', bytes: projectBytes.byteLength, sha256: digest(projectBytes) },
    { source: 'conclave-mcp', label: 'conclave', delivery: 'mcp', load: 'unverified', bytes: 0 },
    { source: 'user-mcp', label: 'docs', delivery: 'mcp', load: 'unverified', bytes: 0 },
    { source: 'skill', label: 'review', delivery: 'file', load: 'delivered', bytes: skillBytes.byteLength, sha256: digest(skillBytes) }
  ])
  const json = JSON.stringify(receipt)
  for (const raw of [testSecret, 'API_TOKEN', '角色说明', 'private peer instruction', 'This is skill content', 'This is the project instruction', '/private/']) {
    expect(json).not.toContain(raw)
  }
})

it('marks context unsupported by Freehand omitted and deferred instructions unverified', () => {
  const receipt = buildContextReceipt({ ...ids, agent: 'freehand', parts: {
    workspace: '/repo', peerCliInstructions: 'instructions', skills: [{ name: 'review', data: 'skill' }], userMcp: ['docs'], conclaveMcp: true
  } })
  expect(receipt.items.slice(1)).toEqual([
    expect.objectContaining({ source: 'peer-cli', delivery: 'inline', load: 'unverified' }),
    expect.objectContaining({ source: 'conclave-mcp', delivery: 'omitted', load: 'omitted' }),
    expect.objectContaining({ source: 'user-mcp', delivery: 'omitted', load: 'omitted' }),
    expect.objectContaining({ source: 'skill', delivery: 'omitted', load: 'omitted' })
  ])
})

it('caps receipt count and label length', () => {
  const receipt = buildContextReceipt({ ...ids, agent: 'claude', parts: {
    workspace: '/repo', skills: Array.from({ length: 250 }, (_, index) => ({ name: `${index}-${'长'.repeat(200)}`, data: 'a' }))
  } })
  expect(receipt.items).toHaveLength(200)
  expect(receipt.items.at(-1)?.label).toHaveLength(MAX_CONTEXT_RECEIPT_LABEL)
  expect(ContextReceipt.safeParse({ ...receipt, items: [...receipt.items, receipt.items[0]] }).success).toBe(false)
})
