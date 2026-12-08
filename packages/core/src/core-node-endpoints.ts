import type { Node } from '@conclave/protocol'

export type RoutedNode = Node & { transport: Extract<Node['transport'], { kind: 'core' }> }

export function isCoreNode(node: Node): node is RoutedNode {
  return node.transport.kind === 'core'
}

export function coreUrls({ transport }: RoutedNode): string[] {
  return [...new Set([transport.url, ...(transport.fallbackUrls ?? [])].map(url => new URL(url).href))]
}
