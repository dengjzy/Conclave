import { AgentKind, ConversationConfiguration, LaunchRecipe } from '@conclave/protocol'
import { z } from 'zod'

export const GlobalPage = z.enum(['overview', 'matters', 'nodes', 'delivery'])
export type GlobalPage = z.infer<typeof GlobalPage>

const WorkTab = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('matter'), id: z.string() }),
  z.object({ kind: z.literal('conversation'), id: z.string(), workspaceId: z.string().optional(), recipeId: z.string().optional(), matterId: z.string().optional(), label: z.string().optional() }),
  z.object({ kind: z.literal('terminal'), id: z.string() }),
  z.object({
    kind: z.literal('draft'), id: z.string(), paths: z.array(z.string()),
    from: z.object({ key: z.string(), title: z.string(), configuration: ConversationConfiguration }).nullable(),
    target: z.object({ nodeId: z.string(), agent: AgentKind.optional(), provider: z.string().optional() }).nullable(),
    matter: z.object({ id: z.string(), recipe: LaunchRecipe.nullable() }).optional(),
    label: z.string().optional()
  })
])
export type WorkTab = z.infer<typeof WorkTab>

export const WorkspaceTabs = z.object({ page: GlobalPage, tabs: z.array(WorkTab), active: z.string().nullable() })
export type WorkspaceTabs = z.infer<typeof WorkspaceTabs>

export const DEFAULT_WORKSPACE: WorkspaceTabs = { page: 'overview', tabs: [], active: null }

export function workTabKey(tab: WorkTab): string {
  return `${tab.kind}:${tab.id}`
}
