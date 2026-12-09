import type { Conversation } from '@conclave/protocol'
import type { ChatBlock } from './chat-state'

// A child Line belongs to the turn whose message set its parent going; the map holds it under that
// turn's last block, and `trailing` the children made before the loaded page or before any message.
export type PeerChildTurns = { byBlockKey: ReadonlyMap<string, Conversation[]>; trailing: Conversation[] }

// The moment a block's message was sent, when the block holds one of the user's messages.
function messageAt(block: ChatBlock): number | null {
  if (block.kind !== 'entry' || block.entry.kind !== 'item') return null
  return block.entry.item.kind === 'user' ? block.entry.item.at : null
}

// Delegated tasks read in the order they were made.
function byCreation(a: Conversation, b: Conversation): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

// Splits the chat into turns, each running from the user's message to the block before the next one,
// and puts each child under the turn it was made in. A child that falls outside every turn shown —
// an empty chat, or one whose earlier messages are not loaded — stays at the end of the chat, so no
// running child ever disappears from the conversation that spawned it.
export function groupPeerChildrenByBlock(blocks: readonly ChatBlock[], children: readonly Conversation[]): PeerChildTurns {
  const turns: Array<{ start: number; endKey: string }> = []
  for (const block of blocks) {
    const at = messageAt(block)
    if (at !== null) turns.push({ start: at, endKey: block.key })
    else {
      const open = turns.at(-1)
      if (open) open.endKey = block.key
    }
  }
  const byBlockKey = new Map<string, Conversation[]>()
  const trailing: Conversation[] = []
  const ordered = [...children].sort(byCreation)
  if (turns.length === 0) return { byBlockKey, trailing: ordered }
  for (const child of ordered) {
    const turn = turns.findLast((each) => each.start <= child.createdAt)
    if (!turn) {
      trailing.push(child)
      continue
    }
    const held = byBlockKey.get(turn.endKey)
    if (held) held.push(child)
    else byBlockKey.set(turn.endKey, [child])
  }
  return { byBlockKey, trailing }
}

export function orderPeerChildrenLikeChat(blocks: readonly ChatBlock[], children: readonly Conversation[]): Conversation[] {
  const { byBlockKey, trailing } = groupPeerChildrenByBlock(blocks, children)
  return [...blocks.flatMap(block => byBlockKey.get(block.key) ?? []), ...trailing]
}
