import { z } from 'zod'
import { Node, NodeInspection, NodeLease } from './execution-node'
import { Artifact } from './artifact'
import { Matter, MatterTags } from './matter'
import { MatterMediaList, PublicationList } from './matter-media'
import { Resource } from './resource'
import { WorkflowDefinition } from './workflow'
import { StepRun, WorkRun, WorktreeAllocation } from './work-run'
import { SpaceId } from './workbench'
import { TriggerRule, WorkbenchSpaceV2 } from './workflow-space'

const id = z.object({ id: z.string().uuid() })
const space = z.object({ spaceId: SpaceId })
const node = z.object({ id: Node.shape.id })
const ok = z.object({ ok: z.literal(true) })
const step = z.object({ stepRunId: StepRun.shape.id })

export const MatterInput = Matter.omit({ createdAt: true, updatedAt: true }).partial({ id: true }).extend({
  tags: MatterTags.optional(),
  media: MatterMediaList.optional(),
  publications: PublicationList.optional(),
  expectedUpdatedAt: z.number().int().nonnegative().optional()
})
export const ResourceInput = Resource.omit({ createdAt: true, updatedAt: true }).partial({ id: true })
export const TriggerInput = TriggerRule.omit({
  createdAt: true,
  updatedAt: true,
  lastTriggeredAt: true,
  nextRunAt: true
}).partial({ id: true })
export const WorkflowSpaceInput = WorkbenchSpaceV2.omit({ createdAt: true, updatedAt: true })
export const WorkRunStart = space.extend({
  matterId: Matter.shape.id.nullable().optional(),
  workflowId: WorkflowDefinition.shape.id,
  requestId: z.string().min(1).max(240),
  targetNodeId: Node.shape.id.optional()
})

export const WorkflowMcpBinding = z.object({ runId: WorkRun.shape.id, stepRunId: StepRun.shape.id })
export type WorkflowMcpBinding = z.infer<typeof WorkflowMcpBinding>

export const workflowRpcMethods = {
  'nodes.resolveMcp': {
    params: WorkflowMcpBinding.extend({ id: Node.shape.id }),
    result: z.object({ node: Node, readOnly: z.boolean() })
  },
  'resources.resolveMcp': {
    params: WorkflowMcpBinding.extend({ id: Resource.shape.id }),
    result: z.object({ resource: Resource, node: Node, readOnly: z.boolean() })
  },
  'resources.list': { params: space, result: z.array(Resource) },
  'resources.get': { params: id, result: Resource },
  'resources.save': { params: ResourceInput, result: Resource },
  'resources.delete': { params: id, result: ok },
  'nodes.list': { params: z.object({ spaceId: SpaceId.optional() }), result: z.array(Node) },
  'nodes.get': { params: node, result: Node },
  'nodes.testConnection': { params: node, result: NodeInspection },
  'nodes.inspect': { params: node, result: NodeInspection },
  'nodes.save': {
    params: Node.omit({ hasCredential: true }).extend({
      token: z.string().trim().min(1).max(1024).optional(),
      keepCredential: z.boolean().optional()
    }),
    result: Node
  },
  'nodes.delete': { params: node, result: ok },
  'nodes.leases': { params: z.object({ nodeId: Node.shape.id.optional() }), result: z.array(NodeLease) },
  'nodes.verifyLease': {
    params: z.object({ leaseId: NodeLease.shape.id }),
    result: z.object({ released: z.boolean() })
  },
  'nodes.forceReleaseLease': {
    params: z.object({ leaseId: NodeLease.shape.id, note: z.string().trim().min(1).max(1000) }),
    result: ok
  },
  'matters.list': { params: space, result: z.array(Matter) },
  'matters.get': { params: id, result: Matter },
  'matters.save': { params: MatterInput, result: Matter },
  'matters.delete': { params: id, result: ok },
  'workflows.list': { params: space, result: z.array(WorkflowDefinition) },
  'workflows.get': { params: z.object({ id: WorkflowDefinition.shape.id }), result: WorkflowDefinition },
  'workflows.save': { params: WorkflowDefinition, result: WorkflowDefinition },
  'workflows.delete': { params: z.object({ id: WorkflowDefinition.shape.id }), result: ok },
  'runs.start': { params: WorkRunStart, result: WorkRun },
  'runs.get': { params: id, result: WorkRun },
  'runs.list': { params: space.extend({ matterId: Matter.shape.id.optional() }), result: z.array(WorkRun) },
  'runs.steps': { params: z.object({ runId: WorkRun.shape.id }), result: z.array(StepRun) },
  'runs.worktrees': { params: z.object({ runId: WorkRun.shape.id }), result: z.array(WorktreeAllocation) },
  'runs.approve': { params: step, result: StepRun },
  'runs.retry': { params: step, result: StepRun },
  'runs.verifyStep': {
    params: step.extend({ note: z.string().trim().min(1).max(1000), outcome: z.enum(['failed', 'succeeded']) }),
    result: StepRun
  },
  'runs.setHumanPending': { params: step.extend({ pending: z.boolean() }), result: StepRun },
  'runs.cancel': { params: id, result: WorkRun },
  'artifacts.get': { params: id, result: Artifact },
  'artifacts.list': {
    params: space.extend({
      tabId: z.string().min(1).max(120).optional(),
      matterId: Matter.shape.id.optional(),
      runId: WorkRun.shape.id.optional(),
      stepRunId: StepRun.shape.id.optional()
    }),
    result: z.array(Artifact)
  },
  'triggers.list': { params: space, result: z.array(TriggerRule) },
  'triggers.get': { params: id, result: TriggerRule },
  'triggers.save': { params: TriggerInput, result: TriggerRule },
  'triggers.delete': { params: id, result: ok },
  'triggers.fire': { params: id.extend({ eventId: z.string().min(1).max(120) }), result: WorkRun },
  'workbenchesV2.list': { params: z.object({}), result: z.array(WorkbenchSpaceV2) },
  'workbenchesV2.save': { params: WorkflowSpaceInput, result: WorkbenchSpaceV2 },
  'workbenchesV2.delete': { params: z.object({ id: SpaceId }), result: ok }
}

export const workflowNotifications = {
  'runs.changed': z.object({ runId: WorkRun.shape.id }),
  'workbenchV2.changed': z.object({
    entity: z.enum(['space', 'resource', 'node', 'lease', 'matter', 'workflow', 'trigger']),
    id: z.string()
  })
}
