import { z } from 'zod'
import { AgentKind } from './agent'
import { FolderChanges } from './changes'
import { SpaceId } from './workbench'

export const PaneKind = z.enum(['room', 'conversation', 'peers', 'terminal', 'context', 'review', 'media', 'tools', 'delivery'])
export type PaneKind = z.infer<typeof PaneKind>
const Leaf = z.object({ type: z.literal('pane'), id: z.string().min(1).max(100), kind: PaneKind, target: z.string().uuid().optional() })
export type PaneLeaf = z.infer<typeof Leaf>
export type PaneTree = PaneLeaf | { type: 'split'; axis: 'horizontal' | 'vertical'; ratio: number; first: PaneTree; second: PaneTree }
export const MAX_WORKSPACE_PANES = 12

export function paneLeaves(tree: PaneTree): PaneLeaf[] {
  return tree.type === 'pane' ? [tree] : [...paneLeaves(tree.first), ...paneLeaves(tree.second)]
}

// Bound recursion during parsing, before walking input supplied over the wire.
function treeSchema(level: number): z.ZodType<PaneTree> {
  if (level === MAX_WORKSPACE_PANES) return Leaf
  const child = treeSchema(level + 1)
  return z.discriminatedUnion('type', [Leaf, z.object({
    type: z.literal('split'), axis: z.enum(['horizontal', 'vertical']), ratio: z.number().min(0.2).max(0.8),
    first: child, second: child
  })])
}

export const WorkspaceTabState = z.object({
  mode: z.enum(['room', 'tiled']), tree: treeSchema(1), focused: z.string().nullable(),
  inspectorOpen: z.boolean().optional(), seenCheckAt: z.number().optional(),
  inspector: z.enum(['context', 'review', 'media', 'tools', 'delivery']).default('context')
}).refine(state => {
  const leaves = paneLeaves(state.tree)
  return leaves.length <= MAX_WORKSPACE_PANES && new Set(leaves.map(p => p.id)).size === leaves.length &&
    leaves.filter(p => p.kind === 'room').length === 1 &&
    (state.focused === null || leaves.some(p => p.id === state.focused))
}, 'Invalid workspace panes')
export type WorkspaceTabState = z.infer<typeof WorkspaceTabState>

export const RoomMessage = z.object({
  id: z.string().uuid(), conversationId: z.string().uuid(), nodeId: z.string(), agent: AgentKind, text: z.string(),
  sentAt: z.number(), status: z.enum(['deferred', 'sent']), reply: z.string().optional()
})
export type RoomMessage = z.infer<typeof RoomMessage>
const Scope = z.object({ spaceId: SpaceId, tabId: z.string().min(1).max(150) })
const Revision = z.number().int().nonnegative()
const Saved = z.object({ revision: Revision, state: WorkspaceTabState })
const roomStream = { params: Scope, result: z.array(RoomMessage) }
const summon = {
  params: Scope.extend({ matterId: z.string().uuid().optional(), id: RoomMessage.shape.id, conversationId: RoomMessage.shape.conversationId, text: z.string().trim().min(1).max(16000) }),
  result: RoomMessage
}
export const workspacePaneMethods = {
  'workspace.paneState': { params: Scope.extend({ initial: WorkspaceTabState.optional() }), result: Saved.nullable() },
  'workspace.savePanes': { params: Scope.extend({ revision: Revision, state: WorkspaceTabState }), result: Saved },
  'workspace.roomMessages': roomStream,
  'workspace.summon': summon,
  // Retired room API names also receive a retirement rejection rather than method-not-found.
  'workspace.roomStream': roomStream,
  'workspace.summonMember': summon,
  'workspace.testReview': {
    params: z.object({ id: z.string().uuid(), matterId: z.string().uuid().optional() }),
    result: z.object({ check: z.object({ command: z.string(), passed: z.boolean(), summary: z.string(), at: z.number() }), folders: z.array(FolderChanges) }).nullable()
  }
}
