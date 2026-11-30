import { z } from 'zod'
import { AgentKind } from './agent'
import { TextTranslations } from './localization'
import { ModelProviderId } from './model-provider-id'
import { CapabilityAction } from './capability-run'

export const DEFAULT_SPACE_ID = 'default'
export const GENERAL_TEMPLATE_ID = 'general'

export const SpaceId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
export type SpaceId = z.infer<typeof SpaceId>

export const TemplateId = z.string().regex(/^[a-z][a-z0-9._-]{0,79}$/)
export type TemplateId = z.infer<typeof TemplateId>

// What kind of local directory a workbench expects on its items: git repository, plain folder, or none.
export const WorkbenchTargetKind = z.enum(['repo', 'directory', 'none'])
export type WorkbenchTargetKind = z.infer<typeof WorkbenchTargetKind>

export const WorkbenchFieldChoice = z.object({
  value: z.string().max(100),
  label: z.string().min(1).max(100),
  translations: TextTranslations.optional()
})
export type WorkbenchFieldChoice = z.infer<typeof WorkbenchFieldChoice>

export const WorkbenchField = z.object({
  key: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,47}$/),
  label: z.string().min(1).max(80),
  type: z.enum(['text', 'url', 'textarea', 'select', 'tags']),
  placeholder: z.string().max(200).optional(),
  hint: z.string().max(200).optional(),
  required: z.boolean().default(false),
  default: z.string().max(500).optional(),
  options: z.array(WorkbenchFieldChoice).max(40).optional(),
  translations: TextTranslations.optional()
})
export type WorkbenchField = z.infer<typeof WorkbenchField>

// A URL pattern a plugin workbench knows how to pull or match from the quick-entry omnibar.
export const WorkbenchUrlMatcher = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  label: z.string().min(1).max(80),
  pattern: z.string().min(1).max(400),
  provider: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
  hint: z.string().max(200).optional()
})
export type WorkbenchUrlMatcher = z.infer<typeof WorkbenchUrlMatcher>

// A domain workflow action offered on items in a space using this template.
export const WorkbenchWorkflowPreset = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  name: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  promptTemplate: z.string().min(1).max(20_000),
  defaultMode: z.enum(['plan', 'ask', 'auto']).optional()
})
export type WorkbenchWorkflowPreset = z.infer<typeof WorkbenchWorkflowPreset>

export const WorkbenchExtension = z.object({
  name: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80).optional(),
  workflows: z.array(WorkbenchWorkflowPreset).max(16).default([]),
  capabilityActions: z.array(CapabilityAction).max(16).default([])
}).refine((extension) => {
  const ids = [...extension.workflows, ...extension.capabilityActions].map((action) => action.id)
  return ids.length > 0 && new Set(ids).size === ids.length
}, 'A workbench extension needs actions with distinct IDs')

export const InstalledWorkbenchExtension = z.object({ pluginId: z.string(), contribution: WorkbenchExtension })
export type InstalledWorkbenchExtension = z.infer<typeof InstalledWorkbenchExtension>

const extensionIds = z.array(z.string().min(1).max(120)).max(32)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate workbench extension')

// A distribution/output channel recorded on items in a content or delivery workbench.
export const WorkbenchPublisherSpec = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  name: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  fields: z.array(WorkbenchField).max(16).default([])
})
export type WorkbenchPublisherSpec = z.infer<typeof WorkbenchPublisherSpec>

export const WorkbenchPresentation = z.object({
  home: z.enum(['operations', 'editorial']).optional(),
  itemsLabel: z.string().trim().min(1).max(40).optional(),
  itemsLabelEn: z.string().trim().min(1).max(80).optional(),
  itemsView: z.enum(['board', 'list']).optional()
})
export type WorkbenchPresentation = z.infer<typeof WorkbenchPresentation>

// Contributed in a plugin's manifest.json under contributes.workbench.
export const WorkbenchContribution = z.object({
  templateId: TemplateId,
  name: z.string().min(1).max(80),
  nameEn: z.string().min(1).max(80).optional(),
  description: z.string().max(500).default(''),
  descriptionEn: z.string().max(500).optional(),
  icon: z.string().max(32).optional(),
  defaultTarget: WorkbenchTargetKind.default('repo'),
  presentation: WorkbenchPresentation.optional(),
  // Optional preset channel bindings for new spaces: null = all global channels, [] = no external tracker tabs, [...] = specific channels.
  recommendedSources: z.array(z.string().min(1).max(80)).max(50).nullable().optional(),
  // Optional preset MCP server names for new spaces (e.g. ['agent-search'] for a content research workbench).
  recommendedMcpServers: z.array(z.string().min(1).max(200)).max(100).nullable().optional(),
  fields: z.array(WorkbenchField).max(24).default([]),
  urlMatchers: z.array(WorkbenchUrlMatcher).max(16).default([]),
  workflows: z.array(WorkbenchWorkflowPreset).max(16).default([]),
  capabilityActions: z.array(CapabilityAction).max(16)
    .refine((actions) => new Set(actions.map((action) => action.id)).size === actions.length, 'Duplicate capability action id')
    .optional(),
  publishers: z.array(WorkbenchPublisherSpec).max(12).default([]),
  skillPaths: z.array(z.string().min(1).max(240)).max(20).default([])
})
export type WorkbenchContribution = z.infer<typeof WorkbenchContribution>

export const WorkbenchTemplate = WorkbenchContribution.extend({
  pluginId: z.string().nullable(),
  builtin: z.boolean()
})
export type WorkbenchTemplate = z.infer<typeof WorkbenchTemplate>

// A user's isolated workbench instance (e.g. main engineering work vs side-project content studio).
export const WorkbenchSpace = z.object({
  id: SpaceId,
  name: z.string().trim().min(1).max(60),
  icon: z.string().max(32).nullable().default(null),
  color: z.string().max(32).nullable().default(null),
  templateId: TemplateId.default(GENERAL_TEMPLATE_ID),
  extensionIds: extensionIds.optional(),
  defaultAgent: AgentKind.nullable().default(null),
  // Per-agent account id override so different spaces can run separate accounts concurrently.
  agentAccounts: z.partialRecord(AgentKind, z.string().min(1).max(80)).default({}),
  modelProvider: ModelProviderId.nullable().default(null),
  // Null follows all enabled global channels; [] hides external tracker tabs (local + triage + digest only); non-empty restricts to listed ids.
  sourceBindings: z.array(z.string().min(1).max(80)).max(50).nullable().default(null),
  projectPaths: z.array(z.string().trim().min(1)).max(20).default([]),
  // Null hands all configured MCP servers; [] mounts none; a non-empty array restricts this space's agents to the named servers.
  mcpServers: z.array(z.string().min(1).max(200)).max(100).nullable().default(null),
  // Hides item titles outside this space, showing only a numeric badge on the space switcher.
  privacyBadgeOnly: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type WorkbenchSpace = z.infer<typeof WorkbenchSpace>

export const WorkbenchSpaceInput = z.object({
  id: SpaceId.nullable().optional(),
  name: z.string().trim().min(1).max(60),
  icon: z.string().max(32).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  templateId: TemplateId.optional(),
  extensionIds: extensionIds.optional(),
  defaultAgent: AgentKind.nullable().optional(),
  agentAccounts: z.partialRecord(AgentKind, z.string().min(1).max(80)).optional(),
  modelProvider: ModelProviderId.nullable().optional(),
  sourceBindings: z.array(z.string().min(1).max(80)).max(50).nullable().optional(),
  projectPaths: z.array(z.string().trim().min(1)).max(20).optional(),
  mcpServers: z.array(z.string().min(1).max(200)).max(100).nullable().optional(),
  privacyBadgeOnly: z.boolean().optional()
})
export type WorkbenchSpaceInput = z.infer<typeof WorkbenchSpaceInput>

export function spaceIdOf(entity: { spaceId?: string | null }): string {
  return entity.spaceId && entity.spaceId.length > 0 ? entity.spaceId : DEFAULT_SPACE_ID
}

// Local IDs remain stable for the primary template. Additional packages own a separate namespace.
export function composeWorkbenchTemplate(template: WorkbenchTemplate, ids: readonly string[] = [], catalog: readonly InstalledWorkbenchExtension[] = []): WorkbenchTemplate {
  const enabled = ids.flatMap((id) => catalog.filter((entry) => entry.pluginId === id))
  if (!enabled.length) return template
  return {
    ...template,
    workflows: [...template.workflows, ...enabled.flatMap(({ pluginId, contribution }) =>
      contribution.workflows.map((workflow) => ({ ...workflow, id: `${pluginId}:${workflow.id}` })))],
    capabilityActions: [...template.capabilityActions ?? [], ...enabled.flatMap(({ pluginId, contribution }) =>
      contribution.capabilityActions.map((action) => ({ ...action, id: `${pluginId}:${action.id}` })))]
  }
}

export function spaceMatchesSource(space: Pick<WorkbenchSpace, 'sourceBindings'>, provider: string, instance = 'default'): boolean {
  if (space.sourceBindings === null) return true
  if (space.sourceBindings.length === 0) return false
  return space.sourceBindings.includes(provider) || space.sourceBindings.includes(`${provider}/${instance}`)
}
