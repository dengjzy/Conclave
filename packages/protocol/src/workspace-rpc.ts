import { workspacePaneMethods } from './workspace-panes'
import { z } from 'zod'
import { AgentKind } from './agent'
import { Artifact } from './artifact'
import { deliveryRpcMethods } from './delivery-ledger'
import { Commit } from './changes'
import { Conversation } from './conversation'
import { Node } from './execution-node'
import { Terminal } from './terminal'
import { SpaceId } from './workbench'

const space = z.object({ spaceId: SpaceId })
const count = z.number().int().nonnegative()
const Machine = z.object({ node: Node, agents: z.array(AgentKind) })
const RunningConversation = Conversation.pick({ id: true, title: true, agent: true, nodeId: true, workflowManaged: true })
  .extend({ matterId: z.string().uuid().nullable(), updatedAt: z.number() })
const DeliveryCommit = Commit.extend({
  project: z.string(),
  matterId: z.string().uuid().nullable(),
  conversationId: Conversation.shape.id.nullable()
})

export const workspaceRpcMethods = {
  ...workspacePaneMethods,
  ...deliveryRpcMethods,
  'workspace.activity': {
    params: space.extend({ countsOnly: z.boolean().optional() }),
    result: z.object({
      runningCount: count.nullable(),
      pendingOutputs: count,
      nodes: z.array(Machine),
      conversations: z.array(RunningConversation),
      terminals: z.array(Terminal)
    })
  },
  'workspace.delivery': {
    params: space,
    result: z.object({ artifacts: z.array(Artifact), commits: z.array(DeliveryCommit) })
  }
}
