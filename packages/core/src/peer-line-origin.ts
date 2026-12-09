import type { LineOrigin } from '@conclave/protocol'

// A Line an agent opened with `conclave line` names the Line that opened it as its origin, so the
// child lives and dies with its parent.
const PEER_LINE_SOURCE = 'conclave://line'

export function peerLineParentId(origin: LineOrigin | null | undefined): string | null {
  if (origin?.source !== PEER_LINE_SOURCE || !origin.externalId) return null
  return origin.externalId
}
