import { peerCliActive, type AgentKind, type Conversation } from '@conclave/protocol'

// What the machine can reach now, so the note names it without a probe of its own.
export type PeerCliInventory = {
  localAgents?: readonly AgentKind[]
  onlineNodes?: readonly { id: string; label: string }[]
}

type PeerCliConversation = Pick<Conversation, 'peerCliEnabled' | 'peerCliTargets' | 'lineEntry' | 'origin'>

const PEER_COMMANDS = [
  'conclave agents --all-nodes',
  'conclave ask --agent <agent> [--node <nodeId>] --dir <path> --progress [--no-wait] -- "<task>"',
  'conclave send <id> -- "<message>"',
  'conclave wait <id>',
  'conclave read <id>',
  'conclave stop <id>'
].join('; ')

function reachLine(targets: PeerCliConversation['peerCliTargets'], inventory: PeerCliInventory | undefined): string {
  if (targets != null) {
    return `Allowed targets (nodeId:agent): ${targets.map((target) => `${target.nodeId}:${target.agent}`).join(', ')}. Do not invoke other targets.`
  }
  const agents = inventory?.localAgents ?? []
  const nodes = inventory?.onlineNodes ?? []
  if (agents.length === 0 && nodes.length === 0) {
    return 'Run conclave agents --all-nodes to inspect available local agents and online remote nodes.'
  }
  const reachable = [
    agents.length > 0 ? `Local agents: ${agents.join(', ')}` : '',
    nodes.length > 0 ? `online remote nodes: ${nodes.map((node) => `${node.label} (${node.id})`).join(', ')}` : ''
  ].filter(Boolean).join('; ')
  return `${reachable}. Run conclave agents --all-nodes to refresh.`
}

// Told once at the start rather than typed into the chat: how this Line's agent may hand work to
// other agents and nodes, and no more than the Line allows.
export function peerCliInstructions(conversation: PeerCliConversation, inventory?: PeerCliInventory): string | null {
  if (!peerCliActive(conversation)) return null
  const targets = conversation.peerCliTargets
  // Permitting nothing is not permitting anything: there is no one to delegate to.
  if (targets != null && targets.length === 0) return null
  return [
    'You can delegate work to other agents or nodes using the conclave CLI (conclave is on PATH with CONCLAVE_HOME configured).',
    `Commands: ${PEER_COMMANDS}.`,
    reachLine(targets, inventory)
  ].join('\n')
}
