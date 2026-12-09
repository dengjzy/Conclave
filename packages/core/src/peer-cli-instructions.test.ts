import { describe, expect, it } from 'vitest'
import type { Conversation } from '@conclave/protocol'
import { peerCliInstructions, type PeerCliInventory } from './peer-cli-instructions'

type PeerCliConversation = Pick<Conversation, 'peerCliEnabled' | 'peerCliTargets' | 'lineEntry' | 'origin'>

const ordinary: PeerCliConversation = { peerCliEnabled: true }

function noteOf(conversation: PeerCliConversation, inventory?: PeerCliInventory): string {
  const note = peerCliInstructions(conversation, inventory)
  if (note === null) throw new Error('expected peer CLI instructions')
  return note
}
const reach = (conversation: PeerCliConversation, inventory?: PeerCliInventory) => noteOf(conversation, inventory).split('\n')[2]

describe('peer CLI instructions', () => {
  it('tells an ordinary conversation how to delegate, and to look up who it can reach', () => {
    const lines = noteOf(ordinary).split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('You can delegate work to other agents or nodes using the conclave CLI (conclave is on PATH with CONCLAVE_HOME configured).')
    expect(lines[1]).toBe('Commands: conclave agents --all-nodes; conclave ask --agent <agent> [--node <nodeId>] --dir <path> --progress [--no-wait] -- "<task>"; conclave send <id> -- "<message>"; conclave wait <id>; conclave read <id>; conclave stop <id>.')
    expect(lines[2]).toBe('Run conclave agents --all-nodes to inspect available local agents and online remote nodes.')
  })

  it('names the agents and nodes the machine reaches now when discovery knows them', () => {
    expect(reach(ordinary, {
      localAgents: ['claude', 'codex'],
      onlineNodes: [{ id: 'gpu-1', label: 'Build box' }]
    })).toBe('Local agents: claude, codex; online remote nodes: Build box (gpu-1). Run conclave agents --all-nodes to refresh.')
    expect(reach(ordinary, { localAgents: [], onlineNodes: [] }))
      .toBe('Run conclave agents --all-nodes to inspect available local agents and online remote nodes.')
    expect(reach(ordinary, { localAgents: ['pi'] }))
      .toBe('Local agents: pi. Run conclave agents --all-nodes to refresh.')
  })

  it('says nothing where peer CLI is off, for a Line entry or a peer-spawned child', () => {
    expect(peerCliInstructions({ peerCliEnabled: false })).toBeNull()
    expect(peerCliInstructions({ peerCliEnabled: false, lineEntry: true })).toBeNull()
    expect(peerCliInstructions({ lineEntry: true })).toBeNull()
    expect(peerCliInstructions({ origin: { source: 'conclave://line', externalId: 'caller' } })).toBeNull()
  })

  it('lists only the allowed targets and forbids the rest', () => {
    const note = noteOf({ peerCliEnabled: true, peerCliTargets: [
      { nodeId: 'local', agent: 'codex' },
      { nodeId: 'gpu-1', agent: 'freehand' }
    ] }, { localAgents: ['claude', 'codex'], onlineNodes: [{ id: 'gpu-1', label: 'Build box' }] })
    expect(note.split('\n')[2]).toBe('Allowed targets (nodeId:agent): local:codex, gpu-1:freehand. Do not invoke other targets.')
    expect(note).not.toContain('claude')
    expect(note).not.toContain('Build box')
  })

  it('says nothing when no target is allowed', () => {
    expect(peerCliInstructions({ peerCliEnabled: true, peerCliTargets: [] })).toBeNull()
  })
})
