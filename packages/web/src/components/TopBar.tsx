import { openConversationDraft, setFileQuickOpen, setSection, setSettingsOpen, toggleSplit, useCore, useSplitPanes } from '../core-store'
import { t } from '../i18n'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { LINE_PAGES, linePageLabel } from '../workspace-tabs'
import { GearIcon, PlusIcon, SearchIcon, SidebarIcon, SplitIcon } from './icons'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'
import { ConversationSidebarToggle } from './WindowBrand'

export function TopBar({ drawerOpen, onToggleDrawer }: { drawerOpen: boolean; onToggleDrawer: () => void }) {
  const section = useCore(s => s.section)
  const settingsOpen = useCore(s => s.settingsOpen)
  const showingLines = section === 'conversations' && !settingsOpen
  const panes = useSplitPanes()
  const hasLine = useCore(s => Boolean(s.selectedConversationId))
  return (
    <header className="topbar">
      <div className="topbar-space">
        <span className="topbar-brand" aria-label="Conclave">C</span>
        <ConversationSidebarToggle disabled={!showingLines} />
        <button type="button" className="icon-button mobile-nav-bar" aria-label={t('LineShell.sidebar')}
          aria-expanded={drawerOpen} disabled={!showingLines} onClick={onToggleDrawer}>
          <SidebarIcon />
        </button>
        <nav className="workspace-nav" aria-label={t('TopBar.navigation')}>
          {LINE_PAGES.map(page => (
            <button key={page} type="button" data-testid={`nav-${page}`}
              aria-current={section === page && !settingsOpen ? 'page' : undefined}
              onClick={() => setSection(page)}>{linePageLabel(page)}</button>
          ))}
        </nav>
      </div>
      <button type="button" className="button ghost topbar-search" aria-label={t('Shell.command')} title={t('Shell.command')}
        onClick={() => setFileQuickOpen(true, true)}>
        <SearchIcon /><span>{t('LineShell.search')}</span><kbd>{PRIMARY_KEY_LABEL}K</kbd>
      </button>
      <div className="topbar-actions">
        <div className="topbar-node"><NodeQuickSwitcher /></div>
        <button type="button" className="button ghost topbar-split" aria-label={t('LineShell.split')}
          title={`${t('LineShell.split')} (${PRIMARY_KEY_LABEL}\\)`} aria-pressed={Boolean(panes) && showingLines}
          disabled={!showingLines || !hasLine} onClick={toggleSplit}>
          <SplitIcon /><span>{t('LineShell.split')}</span>
        </button>
        <button type="button" className="button primary topbar-new" data-testid="topbar-new-conversation"
          aria-label={t('ConversationDraft.newConversation')} title={`${t('ConversationDraft.newConversation')} (${PRIMARY_KEY_LABEL}N)`}
          onClick={() => openConversationDraft()}>
          <PlusIcon /><span>{t('ConversationDraft.newConversation')}</span>
        </button>
        <button type="button" className="icon-button" data-testid="open-settings" aria-label={t('LineShell.settings')}
          title={`${t('LineShell.settings')} (${PRIMARY_KEY_LABEL},)`} aria-pressed={settingsOpen}
          onClick={() => setSettingsOpen(!settingsOpen)}><GearIcon /></button>
      </div>
    </header>
  )
}
