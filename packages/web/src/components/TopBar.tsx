import { useState } from 'react'
import {
  openConversationDraft, openWorkspaceDrawer, setFileQuickOpen, setNewMatterOpen, setSection, setSettingsOpen,
  useActiveSpace, useCore
} from '../core-store'
import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import type { GlobalPage } from '../workspace-tabs'
import { GearIcon, SlidersIcon, PlusIcon, SearchIcon, SidebarIcon } from './icons'
import { NodeQuickSwitcher } from './NodeQuickSwitcher'
import { Popover } from './Popover'
import { ConversationSidebarToggle } from './WindowBrand'
import { WorkbenchSwitcher } from './WorkbenchSwitcher'

export const GLOBAL_PAGES: readonly GlobalPage[] = ['overview', 'matters', 'nodes', 'delivery']

export function globalPageLabel(page: GlobalPage): string { return t(`Shell.${page}`) }

function WorkspaceNavigation() {
  const spaceId = usePreferences(s => s.activeSpaceId)
  const page = usePreferences(s => s.workspaceTabs[spaceId]?.page ?? 'overview')
  const settingsOpen = useCore(s => s.settingsOpen)
  return (
    <nav className="workspace-nav" aria-label={t('TopBar.navigation')}>
      {GLOBAL_PAGES.map(pageId => (
        <button
          key={pageId}
          type="button"
          data-testid={`nav-${pageId}`}
          data-sidebar-destination
          aria-current={page === pageId && !settingsOpen ? 'page' : undefined}
          onClick={() => setSection(pageId)}
        >{globalPageLabel(pageId)}</button>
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
      <button type="button" data-testid="nav-conversations" data-sidebar-destination className="button ghost" onClick={() => setSection('conversations')}>
        {t('TopBar.conversations')}
      </button>
      <button type="button" data-sidebar-destination className="button ghost" onClick={() => setSettingsOpen(true, 'tools')}>
        <GearIcon />{t('Shell.assembly')}
      </button>
    </div>
  )
}

function CreateMenu() {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <div className="menu-anchor">
      <button type="button" className="button topbar-new" data-testid="topbar-create" aria-label={t('Shell.create')}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <PlusIcon /><span>{t('Shell.create')}</span>
      </button>
      {open && <Popover label={t('Shell.create')} align="end" onClose={close}>
        <button type="button" className="menu-item" data-testid="board-new-matter" onClick={() => { close(); setNewMatterOpen(true) }}>{t('Matter.new')}</button>
        <button type="button" className="menu-item" data-testid="topbar-new-conversation" onClick={() => { close(); openConversationDraft() }}>{t('ConversationDraft.newConversation')}</button>
        <button type="button" className="menu-item" data-testid="nav-conversations" onClick={() => { close(); setSection('conversations') }}>{t('TopBar.conversations')}</button>
      </Popover>}
    </div>
  )
}

export function TopBar({ drawerOpen, onToggleDrawer }: { drawerOpen: boolean; onToggleDrawer: () => void }) {
  const { space } = useActiveSpace()
  const section = useCore(s => s.section)
  const settingsOpen = useCore(s => s.settingsOpen)
  return (
    <header className="topbar">
      <div className="topbar-space">
        <span className="topbar-brand" aria-label="Conclave">C</span>
        <button type="button" className="icon-button mobile-nav-bar" aria-label={t('MobileNav.menu')} aria-expanded={drawerOpen} onClick={onToggleDrawer}>
          <SidebarIcon />
        </button>
        {!drawerOpen && <WorkspaceNavigation />}
        {section === 'conversations' && !settingsOpen && <ConversationSidebarToggle />}
      </div>
      <button type="button" className="button topbar-search" aria-label={t('Shell.command')}
        onClick={() => setFileQuickOpen(true, true)}>
        <SearchIcon /><span>{t('Shell.commandHint')}</span><kbd>{PRIMARY_KEY_LABEL}K</kbd>
      </button>
      <div className="topbar-actions">
        <div className="topbar-node"><NodeQuickSwitcher /></div>
        {drawerOpen ? <strong className="topbar-space-name">{space.name}</strong> : <WorkbenchSwitcher />}
        {!drawerOpen && <CreateMenu />}
        <button type="button" className="icon-button space-context-button" data-testid="open-workspace-drawer"
          title={t('TopBar.configure')} aria-label={t('TopBar.configure')}
          onClick={() => openWorkspaceDrawer('workflow')}>
          <SlidersIcon />
        </button>
        <button type="button" className="button topbar-config" data-testid="open-assembly" aria-label={t('Shell.assembly')}
          onClick={() => setSettingsOpen(true, 'tools')}>
          <GearIcon /><span>{t('Shell.assembly')}</span>
        </button>
      </div>
    </header>
  )
}
