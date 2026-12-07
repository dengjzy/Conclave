import { AgentKind, ConversationConfiguration } from '@conclave/protocol'
import { z } from 'zod'
import { t } from './i18n'

export const LINE_PAGES = ['conversations', 'map', 'nodes'] as const
export type LinePage = typeof LINE_PAGES[number]
export const GlobalPage = z.enum(LINE_PAGES)
export type GlobalPage = z.infer<typeof GlobalPage>

const WorkTab = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation'), id: z.string() }),
  z.object({ kind: z.literal('terminal'), id: z.string() }),
  z.object({
    kind: z.literal('draft'), id: z.string(), paths: z.array(z.string()),
    from: z.object({ key: z.string(), title: z.string(), configuration: ConversationConfiguration }).nullable(),
    target: z.object({ nodeId: z.string(), agent: AgentKind.optional(), provider: z.string().optional() }).nullable()
  })
])
export type WorkTab = z.infer<typeof WorkTab>

// Drop retired matter and coauthor tabs without losing unrelated Line tabs on upgrade.
const legacyTab = z.object({ matter: z.unknown().optional(), matterId: z.string().optional(), label: z.string().optional() })
export const WorkspaceTabs = z.object({
  page: GlobalPage.catch('conversations'),
  tabs: z.array(z.unknown()).transform(tabs => tabs.flatMap(raw => {
    const legacy = legacyTab.safeParse(raw)
    if (legacy.success && (legacy.data.matter || legacy.data.matterId || legacy.data.label)) return []
    const tab = WorkTab.safeParse(raw)
    return tab.success ? [tab.data] : []
  })),
  active: z.string().nullable()
}).transform(layout => ({ ...layout, active: layout.tabs.some(tab => workTabKey(tab) === layout.active) ? layout.active : null }))
export type WorkspaceTabs = z.infer<typeof WorkspaceTabs>

export const DEFAULT_WORKSPACE: WorkspaceTabs = { page: 'conversations', tabs: [], active: null }

export function workTabKey(tab: WorkTab): string {
  return `${tab.kind}:${tab.id}`
}

export function linePageLabel(page: LinePage): string { return t(`LineShell.${page}`) }

export function isLineTab(tab: WorkTab): boolean {
  return tab.kind === 'conversation' || tab.kind === 'draft'
}
