import { AgentKind, ConversationConfiguration, LaunchRecipe } from '@conclave/protocol'
import { z } from 'zod'
import { t } from './i18n'

export const LINE_PAGES = ['conversations', 'map', 'nodes'] as const
export type LinePage = typeof LINE_PAGES[number]
export const GlobalPage = z.enum([...LINE_PAGES, 'overview', 'matters', 'delivery'])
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

export const WorkspaceTabs = z.object({ page: GlobalPage.catch('conversations'), tabs: z.array(WorkTab), active: z.string().nullable() })
export type WorkspaceTabs = z.infer<typeof WorkspaceTabs>

export const DEFAULT_WORKSPACE: WorkspaceTabs = { page: 'conversations', tabs: [], active: null }

export function workTabKey(tab: WorkTab): string {
  return `${tab.kind}:${tab.id}`
}

export function linePageLabel(page: LinePage): string { return t(`LineShell.${page}`) }

export function globalPageLabel(page: GlobalPage): string {
  return page === 'conversations' || page === 'map' || page === 'nodes' ? linePageLabel(page) : t(`Shell.${page}`)
}

export function isLineTab(tab: WorkTab): boolean {
  return (tab.kind === 'conversation' && !tab.matterId) || (tab.kind === 'draft' && !tab.matter)
}
