import { openConversationDraft, setFileQuickOpen, setSection, toggleLiveGrid, useCore } from '../core-store'
import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { LINE_PAGES, linePageLabel } from '../workspace-tabs'
import { LiveGridIcon, PlusIcon, SearchIcon, SidebarIcon } from './icons'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'
import { UtilityToolbar } from './StatusBar'
import { ConversationSidebarToggle } from './WindowBrand'

export function TopBar({ drawerOpen, onToggleDrawer }: { drawerOpen: boolean; onToggleDrawer: () => void }) {
  const section = useCore(s => s.section)
  const settingsOpen = useCore(s => s.settingsOpen)
  const sidebarHidden = usePreferences(s => s.sidebarHidden)
  const showingLines = section === 'conversations' && !settingsOpen
  const liveGridOpen = useCore(s => s.liveGridOpen)
  return (
    <header className="topbar">
      <div className="topbar-space">
        <div className="topbar-sidebar-controls">
          <button type="button" className="icon-button mobile-nav-bar" aria-label={t('LineShell.sidebar')}
            aria-expanded={drawerOpen} disabled={!showingLines} onClick={onToggleDrawer}>
            <SidebarIcon />
          </button>
          <ConversationSidebarToggle disabled={!showingLines} />
          {showingLines && sidebarHidden && !drawerOpen && (
            <button type="button" className="icon-button" data-testid="topbar-new-conversation"
              aria-label={t('ConversationDraft.newConversation')} title={`${t('ConversationDraft.newConversation')} (${PRIMARY_KEY_LABEL}N)`}
              onClick={() => openConversationDraft()}><PlusIcon /></button>
          )}
        </div>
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
        <UtilityToolbar />
        <span className="toolbar-separator" aria-hidden="true" />
        <div className="topbar-node"><NodeQuickSwitcher /></div>
        <button type="button" className="button topbar-live-grid" data-testid="topbar-live-grid" aria-label={t('LineShell.liveGrid')}
          title={`${t('LineShell.liveGrid')} (${PRIMARY_KEY_LABEL}\\)`} aria-pressed={liveGridOpen && showingLines}
          disabled={!showingLines} onClick={toggleLiveGrid}>
          <LiveGridIcon /><span>{t('LineShell.liveGrid')}</span>
        </button>
      </div>
    </header>
  )
}
