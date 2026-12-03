import { z } from 'zod'
import { AgentKind } from './agent'
import { Resource } from './resource'
import { SkillRef } from './skills'
import { SpaceId } from './workbench'

const key = z.string().trim().min(1).max(120)
const itemName = z.string().trim().min(1).max(200)
const scope = z.object({ spaceId: SpaceId })
const relative = z.string().min(1).max(2048).refine(value =>
  !value.includes('\\') && !value.includes(':') && !value.includes('\0') && !value.startsWith('/') &&
  value.split('/').every(part => part !== '..' && part !== '' && (part !== '.' || value === '.')))
const httpUrl = z.string().url().max(2048).refine(value => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
})
export const ExternalAppSpec = scope.extend({
  id: key,
  name: itemName,
  kind: z.enum(['comfyui', 'motionharness', 'other']),
  nodeId: key.default('local'),
  healthUrl: httpUrl.nullable().default(null),
  launchUrl: z.union([httpUrl, z.string().regex(/^motionharness:\/\/[^\s<>"]{1,2000}$/)]),
  sshForwardHint: z.string().trim().max(512).optional(),
  watchDirectory: z.object({ resourceId: z.string().uuid(), relativePath: relative.default('.') }).nullable().default(null),
  resourceHints: z.string().max(200).optional()
})
export type ExternalAppSpec = z.infer<typeof ExternalAppSpec>

export const ToolkitBundle = scope.extend({
  id: key, name: itemName,
  mcpServers: z.array(itemName).max(100).default([]),
  skills: z.array(SkillRef).max(100).default([]),
  externalAppIds: z.array(key).max(64).default([]),
  spaceDefault: z.boolean().default(false)
})
export type ToolkitBundle = z.infer<typeof ToolkitBundle>
export const ToolSelection = ToolkitBundle.pick({ mcpServers: true, skills: true })
export type ToolSelection = z.infer<typeof ToolSelection>
export const ToolkitContext = scope.extend({
  tabId: key.optional(), conversationId: z.string().uuid().optional(), matterId: z.string().uuid().nullish(), recipeId: key.nullish(), agent: AgentKind.nullish()
})
export type ToolkitContext = z.infer<typeof ToolkitContext>

export const AppHealth = z.object({
  status: z.enum(['offline', 'ready', 'busy']),
  queue: z.number().int().nonnegative().optional(), vram: z.string().max(120).optional(), checkedAt: z.number()
})
export type AppHealth = z.infer<typeof AppHealth>

export const AppFile = z.object({
  relativePath: relative, digest: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().nonnegative(),
  thumbnail: z.string().max(90000).optional()
})
export type AppFile = z.infer<typeof AppFile>
export const WatchedMedia = AppFile.extend({
  id: z.string().uuid(), kind: z.enum(['media', 'media_bundle']), appId: key, nodeId: key, resourceId: z.string().uuid(),
  tabId: key, matterId: z.string().uuid().nullable(), revision: z.number().int().positive(), createdAt: z.number()
})
export type WatchedMedia = z.infer<typeof WatchedMedia>

export const ToolkitState = z.object({
  bundles: z.array(ToolkitBundle), enabled: z.array(key), apps: z.array(ExternalAppSpec),
  tools: z.array(z.object({
    kind: z.enum(['MCP', 'Skill']), name: itemName, repo: key.optional(), active: z.boolean(),
    scopes: z.array(z.enum(['core', 'space', 'tab', 'agent']))
  })), outputs: z.array(WatchedMedia)
})
export type ToolkitState = z.infer<typeof ToolkitState>
const appKey = scope.extend({ id: key })
const ok = z.object({ ok: z.literal(true) })
export const toolkitNotifications = { 'toolkits.changed': scope }
export const toolkitRpcMethods = {
  'toolkits.list': { params: ToolkitContext, result: ToolkitState },
  'toolkits.configureSession': { params: z.object({ id: z.string().uuid(), selection: ToolSelection.nullable() }), result: ok },
  'toolkits.activate': { params: ToolkitContext.required({ tabId: true }), result: ok },
  'toolkits.save': { params: ToolkitBundle, result: ToolkitBundle },
  'toolkits.mount': { params: ToolkitContext.required({ tabId: true }).extend({ id: key, enabled: z.boolean() }), result: ok },
  'toolkits.remove': { params: appKey, result: ok },
  'externalApps.save': { params: ExternalAppSpec, result: ExternalAppSpec },
  'externalApps.remove': { params: appKey, result: ok },
  'externalApps.probe': { params: appKey, result: AppHealth },
  'externalApps.nodeHealth': { params: z.object({ url: httpUrl }), result: AppHealth },
  'externalApps.resources': { params: scope.extend({ nodeId: key }), result: z.array(Resource) },
  'externalApps.scanDirectory': {
    params: scope.extend({ directory: ExternalAppSpec.shape.watchDirectory.unwrap().unwrap(), after: z.string().max(2048).optional() }),
    result: z.object({ files: z.array(AppFile).max(32), next: z.string().nullable() })
  }
}
