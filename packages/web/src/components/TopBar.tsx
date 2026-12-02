import { useMemo } from 'react'
import { conversationHistory } from '../conversation-history'
import {
  openWorkspaceDrawer, setFileQuickOpen, setNewMatterOpen, setSection, setSettingsOpen,
  useActiveSpace, useCore, type Section
} from '../core-store'
import { t } from '../i18n'
import { spaceNodes, visibleMatters } from '../matter-board'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { filterConversationsForSpace } from '../workbench-filter'
import { GearIcon, PlusIcon, SearchIcon, SidebarIcon } from './icons'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'
import { ConversationSidebarToggle } from './WindowBrand'
import { WorkbenchSwitcher } from './WorkbenchSwitcher'

function WorkspaceNavigation() {
  const { space } = useActiveSpace()
  const section = useCore((s) => s.section)
  const settingsOpen = useCore((s) => s.settingsOpen)
  const matters = useCore((s) => s.matters)
  const conversations = useCore((s) => s.conversations)
  const nodes = spaceNodes(useCore((s) => s.nodes), space.id)
  const freeCount = useMemo(
    () => conversationHistory(filterConversationsForSpace(conversations, space.id)).filter((row) => row.value.archivedAt == null).length,
    [conversations, space.id]
  )
  const items: { section: Section; label: string; count: number | string }[] = [
    { section: 'matters', label: t('Matter.matters'), count: visibleMatters(matters, space.id).length },
    { section: 'conversations', label: t('TopBar.conversations'), count: freeCount },
    { section: 'nodes', label: t('Nodes.hub'), count: `${nodes.filter((node) => node.status === 'online').length}/${nodes.length}` }
  ]
  return (
    <nav className="workspace-nav" aria-label={t('TopBar.navigation')}>
      {items.map((item) => (
        <button
          key={item.section}
          type="button"
          data-testid={`nav-${item.section}`}
          data-sidebar-destination
          aria-current={section === item.section && !settingsOpen ? 'page' : undefined}
          onClick={() => setSection(item.section)}
        >
          {item.label}<span className="workspace-nav-count">{item.count}</span>
        </button>
      ))}
    </nav>
  )
}

export function MobileDrawerNav() {
  return (
    <div className="mobile-drawer-nav">
      <div className="mobile-drawer-space">
        <span className="topbar-brand" aria-label="Conclave">C</span>
        <WorkbenchSwitcher />
      </div>
      <WorkspaceNavigation />
      <button type="button" data-sidebar-destination className="button ghost" onClick={() => setSettingsOpen(true)}>
        <GearIcon />{t('StatusBar.settings')}
      </button>
    </div>
  )
}

export function TopBar({ drawerOpen, onToggleDrawer }: { drawerOpen: boolean; onToggleDrawer: () => void }) {
  const { space } = useActiveSpace()
  const section = useCore((s) => s.section)
  const settingsOpen = useCore((s) => s.settingsOpen)
  return (
    <header className="topbar">
      <div className="topbar-space">
        <span className="topbar-brand" aria-label="Conclave">C</span>
        <button type="button" className="icon-button mobile-nav-bar" aria-label={t('MobileNav.menu')} aria-expanded={drawerOpen} onClick={onToggleDrawer}>
          <SidebarIcon />
        </button>
        {drawerOpen ? <strong className="topbar-space-name">{space.name}</strong> : <WorkbenchSwitcher />}
        {section === 'conversations' && !settingsOpen && <ConversationSidebarToggle />}
      </div>
      {!drawerOpen && <WorkspaceNavigation />}
      <div className="topbar-actions">
        <div className="topbar-node"><NodeQuickSwitcher /></div>
        <button
          type="button"
          className="button topbar-search"
          aria-label={t('chatTools.search')}
          title={`${t('chatTools.search')} (${PRIMARY_KEY_LABEL}K)`}
          onClick={() => setFileQuickOpen(true)}
        >
          <SearchIcon /><span>{t('chatTools.search')}</span><kbd>{PRIMARY_KEY_LABEL}K</kbd>
        </button>
        <button className="button primary topbar-new" type="button" data-testid="board-new-matter" aria-label={t('Matter.new')} onClick={() => setNewMatterOpen(true)}>
          <PlusIcon /><span>{t('Matter.new')}</span>
        </button>
        <button
          type="button"
          className="icon-button topbar-config" data-testid="open-workspace-drawer"
          title={t('TopBar.configure')}
          aria-label={t('TopBar.configure')}
          onClick={() => openWorkspaceDrawer('workflow')}
        >
          <GearIcon />
        </button>
      </div>
    </header>
  )
}
