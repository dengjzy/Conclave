import { z } from 'zod'

export const ResourceKind = z.enum(['git_repo', 'directory', 'database', 'remote_ref'])

export const ResourceAccess = z.enum(['worktree', 'in_place', 'read_only'])

export const ArgConstraint = z.object({
  allowOmitted: z.boolean().default(false),
  allowedValues: z.array(z.union([z.string(), z.boolean(), z.number()])).optional(),
  forbiddenValues: z.array(z.union([z.string(), z.boolean(), z.number()])).optional()
})

export const McpToolFilterRule = z.object({
  tool: z.string().min(1),

  args: z.record(z.string(), ArgConstraint).optional(),
  strictArgs: z.boolean().default(false)
})

export const ResourceConnector = z.object({
  mcpServerName: z.string().min(1).max(120).optional(),
  mcpStdio: z
    .object({
      command: z.string().min(1),
      args: z.array(z.string()).default([]),
      envKeys: z.array(z.string()).default([])
    })
    .optional(),
  mcpHttpUrl: z.string().url().optional(),
  readOnlyRules: z.array(McpToolFilterRule).optional(),
  syncCommand: z.array(z.string().min(1)).min(1).optional()
})

export const Resource = z.object({
  id: z.string().uuid(),
  spaceId: z.string().nullable().default(null),
  kind: ResourceKind,
  label: z.string().trim().min(1).max(120),
  nodeId: z.string().min(1).default('local'),
  uriOrPath: z.string().trim().min(1).max(4096),
  defaultAccess: ResourceAccess,
  connector: ResourceConnector.nullable().default(null),
  metadata: z.record(z.string(), z.string()).default({}),
  createdAt: z.number(),
  updatedAt: z.number()
})

export type ResourceKind = z.infer<typeof ResourceKind>
export type ResourceAccess = z.infer<typeof ResourceAccess>
export type ArgConstraint = z.infer<typeof ArgConstraint>
export type McpToolFilterRule = z.infer<typeof McpToolFilterRule>
export type ResourceConnector = z.infer<typeof ResourceConnector>
export type Resource = z.infer<typeof Resource>
