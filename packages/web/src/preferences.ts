import { AGENT_KINDS, AgentKind, LanguagePreference, upgradeLegacyPermissionMode } from '@conclave/protocol'
import { z } from 'zod'
import { create } from 'zustand'
import { PALETTES } from './palettes'
import { DEFAULT_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from './sidebar-width'
import { WorkspaceTabs } from './workspace-tabs'
import { MIN_SIDE_PANEL_RATIO, MAX_SIDE_PANEL_RATIO } from './components/side-panel-size'

export const MIN_FILE_TREE_WIDTH = 120
export const MAX_FILE_TREE_WIDTH = 600
export const DEFAULT_FILE_TREE_WIDTH = 220
export const CONVERSATION_GROUPS = ['none', 'project', 'node', 'agent', 'status'] as const
export const CONVERSATION_SORTS = ['recent', 'created', 'title'] as const
export const CONVERSATION_DENSITIES = ['comfortable', 'compact'] as const

// This window keeps its own layout and conversation preferences.
const Preferences = z.object({
  language: LanguagePreference.default('zh-CN').catch('zh-CN'),
  theme: z.enum(['system', 'light', 'dark']).default('light').catch('light'),
  // The set of colours the interface is drawn in; each has a light and a dark side.
  palette: z.enum(PALETTES).catch('studio'),
  terminalFontSize: z.number().int().min(10).max(20).catch(12),
  // How far apart the terminal's lines are, as a multiple of the font's own line: Geist Mono's is
  // already a third taller than its size, enough as it is.
  terminalLineHeight: z.number().min(1).max(2).catch(1),
  // On, a new terminal's zsh gets a prompt in colour where the user never set one (core's ShellPrompt).
  colorPrompt: z.boolean().catch(true),
  // The family code and the terminal are set in, as the user picked it; empty, the bundled one.
  codeFontFamily: z.string().max(200).catch(''),
  // The family Chinese in code and the terminal is set in, where the code font has none; empty,
  // the platform's own.
  codeCjkFontFamily: z.string().max(200).catch(''),
  chatFontSize: z.number().int().min(10).max(20).catch(14),
  // What the chat is set in: the system's font, a serif for the prose, or a family the user
  // picked from those installed (chatFontFamily). A preset since dropped reads as the system's.
  chatFont: z.enum(['system', 'serif', 'custom']).catch('system'),
  chatFontFamily: z.string().max(200).catch(''),
  // The family the chat's Chinese is set in, whatever the font above; empty, the one that goes
  // with it (PingFang, or Songti beside a serif).
  chatCjkFontFamily: z.string().max(200).catch(''),
  // How wide a chat's messages and composer may grow: 800px, 1200px, or the whole chat pane (100%).
  chatWidth: z.enum(['narrow', 'medium', 'full']).catch('full'),
  // Off, a finished turn's work stays in view rather than behind how long it worked.
  foldTurns: z.boolean().catch(true),
  showUsage: z.boolean().catch(true),
  // Hidden only from the status bar; quota tracking and agent availability stay unchanged.
  hiddenUsageAgents: z.array(AgentKind).catch([]),
  // Off, nothing is said when the window is not in front; the badge count stays.
  notifications: z.boolean().catch(true),
  usageDisplay: z.enum(['used', 'remaining']).catch('used'),
  // On, the usage card says how to spend each agent's quota against its clock, pickers mark the
  // agent best used now, and notifications tell of quota about to go unused or running out early.
  quotaAdvice: z.boolean().catch(true),
  // The permission mode a plan is carried out in, as last picked; where the stage lacks it, auto,
  // then accepting edits.
  planRunMode: z.enum(['auto', 'acceptEdits', 'ask', 'bypass']).catch('auto'),
  // Default permission mode for new conversations; defaults to 'auto'.
  globalDefaultPermission: z.enum(['auto', 'acceptEdits', 'ask', 'plan', 'bypass']).catch('auto'),
  // Optional per-agent overrides for default permission mode.
  agentDefaultPermissions: z.partialRecord(AgentKind, z.string()).catch({}),
  // Agents the user turned off: found here, but not offered for new conversations.
  // Every agent found is on until turned off.
  disabledAgents: z.array(AgentKind).catch([]),
  // On, the sidebar is put away and the panes take the whole window.
  sidebarHidden: z.boolean().catch(false),
  // As the user dragged it, before the cap a small window puts on it.
  sidebarWidth: z.number().int().min(MIN_SIDEBAR_WIDTH).max(MAX_SIDEBAR_WIDTH).catch(DEFAULT_SIDEBAR_WIDTH),
  // The file tree's width beside the inspector's editor, as the user dragged it.
  fileTreeWidth: z.number().int().min(MIN_FILE_TREE_WIDTH).max(MAX_FILE_TREE_WIDTH).catch(DEFAULT_FILE_TREE_WIDTH),
  // The app the file panel's open button uses, by its id; empty until one is picked.
  openWithApp: z.string().max(100).catch(''),
  // Legacy two-pane layout retained for compatibility.
  splitPanes: z.array(z.string()).max(2).catch([]),
  splitLast: z.array(z.string()).max(2).catch([]),
  spaceSplits: z.record(z.string(), z.object({
    panes: z.array(z.string()).max(2), last: z.array(z.string()).max(2)
  })).catch({}),
  workspaceTabs: z.record(z.string(), WorkspaceTabs).catch({}),
  savedWorkbenchViews: z.record(z.string(), z.string()).catch({}),
  splitRatio: z.number().min(0.25).max(0.75).catch(0.5),
  gitGraphDetailRatio: z.number().min(MIN_SIDE_PANEL_RATIO).max(MAX_SIDE_PANEL_RATIO).catch(0.4),
  // How the Git page takes in a remote that rejected a push before pushing again; ask leaves it to the user.
  gitPushRejectedUpdate: z.enum(['ask', 'merge', 'rebase']).catch('ask'),
  conversationGroup: z.enum(CONVERSATION_GROUPS).catch('status'),
  // Conversation groups folded in the sidebar, by grouping and group ("project:group:conclave").
  foldedConversationGroups: z.array(z.string()).catch([]),
  conversationSort: z.enum(CONVERSATION_SORTS).catch('recent'),
  // Compact, a conversation's row is its title alone; the rest is in the details its row shows on hover.
  conversationDensity: z.enum(CONVERSATION_DENSITIES).catch('comfortable'),
  // Off, archived conversations stay out of the sidebar, found only by a search.
  showArchivedConversations: z.boolean().catch(false),
  // The model each agent does small jobs with (helpers, titles, commit messages), where
  // the user picked one; otherwise its cheapest.
  quickModels: z.partialRecord(AgentKind, z.string().min(1)).catch({}),
  // Preferred board vs dense list layout on the workspace home.
  matterView: z.enum(['board', 'list']).catch('board'),
  // Currently active workbench space ID (work, side-project, or default).
  activeSpaceId: z.string().min(1).max(64).catch('default')
})
export type Preferences = z.infer<typeof Preferences>

const STORAGE_KEY = 'conclave.preferences'

// Each field falls back on its own, so one bad or outdated value never resets the rest.
function load(): Preferences {
  let saved: unknown = {}
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    // Unreadable storage: start from defaults.
  }
  // 0.15.8 kept them as translateModels, before commit messages used them too.
  if (typeof saved === 'object' && saved !== null && 'translateModels' in saved && !('quickModels' in saved)) {
    saved = { ...saved, quickModels: saved.translateModels }
  }
  if (typeof saved === 'object' && saved !== null) {
    if ('language' in saved && saved.language === 'system') saved.language = 'zh-CN'
    if ('theme' in saved && saved.theme === 'system') saved.theme = 'light'
  }
  const parsed = Preferences.safeParse(saved)
  if (!parsed.success) return DEFAULT_PREFERENCES
  const preferences = parsed.data
  if (typeof saved === 'object' && saved !== null && !('permissionModesVersion' in saved && saved.permissionModesVersion === 2)) {
    for (const agent of AGENT_KINDS) {
      const mode = preferences.agentDefaultPermissions[agent]
      if (mode) preferences.agentDefaultPermissions[agent] = upgradeLegacyPermissionMode(agent, mode)
    }
    for (const layout of Object.values(preferences.workspaceTabs)) {
      for (const tab of layout.tabs) {
        const config = tab.kind === 'draft' ? tab.from?.configuration : null
        if (config?.permissionMode) config.permissionMode = upgradeLegacyPermissionMode(config.agent, config.permissionMode)
      }
    }
  }
  return preferences
}

// What each preference is before the user changes it, for a setting's 恢复默认.
export const DEFAULT_PREFERENCES: Preferences = Preferences.parse({ language: 'zh-CN', theme: 'light', chatWidth: 'full' })

export const usePreferences = create<Preferences>()(() => load())

// Another window of the app changed them (the card of waiting requests follows the main window's
// theme and settings); storage events come only from other windows.
export function followPreferences(): void {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) usePreferences.setState(load())
  })
}

usePreferences.subscribe((preferences) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...preferences, permissionModesVersion: 2 }))
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
})

export function setPreference<K extends keyof Preferences>(key: K, value: Preferences[K]): void {
  usePreferences.setState({ [key]: value })
}
