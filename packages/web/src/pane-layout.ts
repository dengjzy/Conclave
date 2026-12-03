import { type PaneLeaf, type PaneTree, type WorkspaceTabState, paneLeaves } from '@conclave/protocol'

export function initialPanes(studio: boolean, mode: WorkspaceTabState['mode'] = 'room'): WorkspaceTabState {
  return { mode, focused: null, inspector: 'context', tree: {
    type: 'split', axis: 'horizontal', ratio: 0.56, first: { type: 'pane', id: 'room', kind: 'room' },
    second: { type: 'split', axis: 'vertical', ratio: 0.52,
      first: { type: 'pane', kind: studio ? 'media' : 'context', id: 'source' },
      second: { type: 'pane', kind: studio ? 'tools' : 'review', id: 'results' } }
  } }
}

export function replacePane(tree: PaneTree, id: string, replace: (pane: PaneLeaf) => PaneTree): PaneTree {
  if (tree.type === 'pane') return tree.id === id ? replace(tree) : tree
  return { ...tree, first: replacePane(tree.first, id, replace), second: replacePane(tree.second, id, replace) }
}

export function closePane(tree: PaneTree, id: string): PaneTree | null {
  if (tree.type === 'pane') return tree.id === id && tree.kind !== 'room' ? null : tree
  const first = closePane(tree.first, id)
  const second = closePane(tree.second, id)
  return first && second ? { ...tree, first, second } : first ?? second
}

export function swapPane(tree: PaneTree, id: string): PaneTree {
  const leaves = paneLeaves(tree)
  const index = leaves.findIndex(pane => pane.id === id)
  const current = leaves[index]
  const next = leaves[(index + 1) % leaves.length]
  if (!current || !next || current === next) return tree
  const swap = (node: PaneTree): PaneTree => node.type === 'split'
    ? { ...node, first: swap(node.first), second: swap(node.second) }
    : node.id === id ? next : node.id === next.id ? current : node
  return swap(tree)
}

export function equalPanes(tree: PaneTree): PaneTree {
  return tree.type === 'pane' ? tree : { ...tree, ratio: 0.5, first: equalPanes(tree.first), second: equalPanes(tree.second) }
}
