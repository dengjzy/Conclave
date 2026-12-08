import { z } from 'zod'
import { WorkbenchField, WorkbenchSpace } from './workbench'
import { CalendarSchedule } from './calendar-schedule'
import { WorkflowDefinition } from './workflow'

export const StageSemantic = z.enum(['pending', 'running', 'review', 'done', 'custom'])
export type StageSemantic = z.infer<typeof StageSemantic>

export const WorkspaceProject = z.object({
  nodeId: z.string().min(1).default('local'),
  path: z.string().trim().min(1),
  label: z.string().trim().min(1).max(120).optional()
})
export type WorkspaceProject = z.infer<typeof WorkspaceProject>

export const WorkbenchSpaceV2 = WorkbenchSpace.extend({
  stages: z.array(z.object({ key: z.string().min(1), title: z.string().min(1), semantic: StageSemantic.optional() })).default([]),
  fields: z.array(WorkbenchField).default([]),
  projects: z.array(WorkspaceProject).max(60).default([]),
  resourceIds: z.array(z.string().uuid()).default([]),
  defaultNodeId: z.string().default('local'),
  mcpNodeIds: z.array(z.string()).default([]),
  workflowIds: z.array(z.string()).default([])
})
export type WorkbenchSpaceV2 = z.infer<typeof WorkbenchSpaceV2>

export function spaceProjects(space: Pick<WorkbenchSpaceV2, 'projectPaths' | 'projects'>): WorkspaceProject[] {
  const projects = [...space.projects, ...space.projectPaths.map(path => ({ nodeId: 'local', path }))]
  const unique = new Map<string, WorkspaceProject>()
  for (const project of projects) {
    const key = `${project.nodeId}:${project.path}`
    if (!unique.has(key)) unique.set(key, project)
  }
  return [...unique.values()]
}

export const TriggerRule = z.object({
  id: z.string().uuid(),
  spaceId: WorkbenchSpace.shape.id,
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  workflowId: WorkflowDefinition.shape.id,
  matterId: z.string().uuid().nullable().default(null),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('manual') }),
    z.object({ kind: z.literal('schedule'), schedule: CalendarSchedule }),
    z.object({ kind: z.literal('watcher'), resourceId: z.string().uuid() })
  ]),
  lastTriggeredAt: z.number().nullable().default(null),
  nextRunAt: z.number().nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type TriggerRule = z.infer<typeof TriggerRule>
