import type { UtilityPanelKind } from './utility-panel-order'
import { conversationDraftVisible, focusSplitPane, selectMatter, setFileQuickOpen, setNewMatterOpen, setSettingsOpen, toggleFilesPanel, toggleSplit, toggleTerminalPanel, useCore, useSplitPanes } from './core-store'
import { MatterBoard, NewMatterDialog, SidebarMatters } from './components/MatterBoard'
import { MatterDetail } from './components/MatterDetail'
import './matter-workspace.css'
import { t, useLocale } from './i18n'
import { useEffect, useState } from 'react'
import { ArrowLeftIcon, SidebarIcon } from './components/icons'
import { SettingsPage } from './components/SettingsPage'
import { ProjectTrustDialog } from './components/ProjectTrustDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ConversationList } from './components/ConversationList'
import { Sidebar } from './components/Sidebar'
import { ConversationView } from './components/ConversationView'
import { ConversationSplit } from './components/ConversationSplit'
import { ConversationDrafts } from './components/ConversationDrafts'
import { StatusBar } from './components/StatusBar'
import { hasPrimaryModifier } from './shortcut-keys'
import { UtilityPanelDock } from './components/UtilityPanelDock'
import { FileQuickOpen } from './components/FileQuickOpen'
import { WindowBrand } from './components/WindowBrand'
import { ErrorToast } from './components/ErrorToast'
import { WorkbenchSwitcher } from './components/WorkbenchSwitcher'
import { WorkbenchDialog } from './components/WorkbenchDialog'
import { usePreferences } from './preferences'
import { usePortPolling } from './port-state'

function inTerminal(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.closest('.xterm') !== null
}

export function App() {
  useLocale((state) => state.locale)
  usePortPolling()
  const activeSpaceId = usePreferences(s => s.activeSpaceId)
  const section = useCore((s) => s.section)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const splitPanes = useSplitPanes()
  const conversationDraft = useCore((s) => s.conversationDraft)
  const showingDraft = useCore(conversationDraftVisible)
  const selectedId = useCore(s => s.selectedMatterId)
  const error = useCore((s) => s.error)
  const newMatterOpen = useCore(s => s.newMatterOpen)
  const workbenchDialogOpen = useCore((s) => s.workbenchDialogOpen)
  const settingsOpen = useCore(s => s.settingsOpen)
  const terminalPanelOpen = useCore((s) => s.terminalPanelOpen)
  const terminalMaximized = useCore((s) => s.terminalMaximized)
  const portsPanelOpen = useCore((s) => s.portsPanelOpen)
  const portsMaximized = useCore((s) => s.portsMaximized)
  const filesPanelOpen = useCore((s) => s.filesPanelOpen)
  const filesMaximized = useCore((s) => s.filesMaximized)
  const fileQuickOpen = useCore((s) => s.fileQuickOpen)
  const utilityPanelOrder = useCore((s) => s.utilityPanelOrder)
  const sidebarHidden = usePreferences((s) => s.sidebarHidden)
  const maximizedUtility: UtilityPanelKind | undefined = terminalPanelOpen && terminalMaximized
    ? 'terminal'
    : portsPanelOpen && portsMaximized
      ? 'ports'
      : filesPanelOpen && filesMaximized
        ? 'files'
        : undefined

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isN = event.key.toLowerCase() === 'n'
      const isK = event.key.toLowerCase() === 'k'
      const isPrimaryN = hasPrimaryModifier(event) && isN
      const isAltN = event.altKey && !event.ctrlKey && !event.metaKey && isN
      const isPrimaryK = hasPrimaryModifier(event) && !event.shiftKey && !event.altKey && isK

      // Alt+N and Ctrl/⌘+N create a matter.
      if (isPrimaryN || isAltN) {
        event.preventDefault()
        event.stopPropagation()
        setNewMatterOpen(true)
        return
      }

      // Ctrl+K / ⌘K and Ctrl+P / ⌘P opens Quick Search
      if (isPrimaryK) {
        event.preventDefault()
        event.stopPropagation()
        if (!useCore.getState().settingsOpen) setFileQuickOpen(true)
        return
      }

      const plain = hasPrimaryModifier(event) && !event.shiftKey && !event.altKey
      if (plain && event.key.toLowerCase() === 'p' && !inTerminal(event)) {
        // ⌘P as in VS Code; Ctrl+P inside a shell is its own (previous command).
        event.preventDefault()
        event.stopPropagation()
        if (!useCore.getState().settingsOpen) setFileQuickOpen(true)
      } else if (hasPrimaryModifier(event) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        event.stopPropagation()
        toggleFilesPanel()
      } else if (plain && event.key === ',') {
        event.preventDefault()
        event.stopPropagation()
        setSettingsOpen(!useCore.getState().settingsOpen)
      } else if (plain && (event.key === '1' || event.key === '2') && focusSplitPane(event.key === '1' ? 0 : 1)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (plain && event.key === '\\' && useCore.getState().section === 'conversations' && !useCore.getState().settingsOpen) {
        event.preventDefault()
        event.stopPropagation()
        toggleSplit()
      } else if (event.key === 'Escape' && useCore.getState().settingsOpen && !useCore.getState().newMatterOpen) {
        setSettingsOpen(false)
      } else if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"]'))) {
        selectMatter(null)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

  // Ctrl+` everywhere, as in VS Code. Caught before the focused terminal sees it, which would
  // otherwise send the shell a NUL.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === '`') {
        event.preventDefault()
        event.stopPropagation()
        void toggleTerminalPanel()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // Files dragged anywhere but a drop target are swallowed here rather than opened by the window.
  useEffect(() => {
    const swallow = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
    }
    window.addEventListener('dragover', swallow)
    window.addEventListener('drop', swallow)
    return () => {
      window.removeEventListener('dragover', swallow)
      window.removeEventListener('drop', swallow)
    }
  }, [])

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('detail')

  const displayedMobileView = settingsOpen || selectedId || selectedConversationId || conversationDraft ? 'detail' : mobileView

  const onMobileSelect = () => {
    setMobileView('detail')
    setMobileDrawerOpen(false)
  }

  const handleBackToList = () => {
    selectMatter(null)
    setMobileView('list')
    setMobileDrawerOpen(false)
  }

  return (
    <div
      className="app"
      data-sidebar-hidden={(sidebarHidden && !settingsOpen) || undefined}
      data-has-detail={(settingsOpen || selectedConversationId || selectedId || conversationDraft) ? 'true' : undefined}
      data-mobile-view={displayedMobileView}
    >
      {displayedMobileView === 'detail' && (
        <header className="mobile-nav-bar">
          <button
            type="button"
            className="mobile-nav-btn"
            onClick={handleBackToList}
            aria-label={t('MobileNav.backToList')}
          >
            <ArrowLeftIcon />
            <span>{t('MobileNav.list')}</span>
          </button>
          <span className="mobile-nav-title">{settingsOpen ? t('StatusBar.settings') : t('Workbench.switcherLabel')}</span>
          <button
            type="button"
            className="mobile-nav-btn"
            onClick={() => {
              if (settingsOpen) setSettingsOpen(false)
              setMobileDrawerOpen((v) => !v)
            }}
            aria-label={t('MobileNav.menu')}
          >
            <SidebarIcon />
          </button>
        </header>
      )}
      {mobileDrawerOpen && (
        <div
          className="mobile-drawer-backdrop"
          onClick={() => setMobileDrawerOpen(false)}
          aria-hidden="true"
        />
      )}
      <main className="workspace" data-utility-maximized={maximizedUtility}>
        {settingsOpen ? (
          <SettingsPage />
        ) : (
          <>
            <Sidebar
              hidden={sidebarHidden}
              drawer={mobileDrawerOpen}
              onDrawerClose={() => setMobileDrawerOpen(false)}
              onItemSelect={onMobileSelect}
            >
              <WorkbenchSwitcher />
              <SidebarMatters key={activeSpaceId} />
              <ConversationList />
            </Sidebar>
            {showingDraft ? (
              <ConversationDrafts />
            ) : section === 'conversations' ? (
              splitPanes && selectedConversationId ? <ConversationSplit panes={splitPanes} active={selectedConversationId} /> :
              selectedConversationId ? <ConversationView key={selectedConversationId} id={selectedConversationId} /> :
                <MatterBoard />
            ) : selectedId ? <MatterDetail key={selectedId} id={selectedId} /> : <MatterBoard />}
          </>
        )}
        {(portsPanelOpen || terminalPanelOpen || filesPanelOpen) && (
          <UtilityPanelDock
            open={{ terminal: terminalPanelOpen, ports: portsPanelOpen, files: filesPanelOpen }}
            maximized={maximizedUtility}
            order={utilityPanelOrder}
          />
        )}
      </main>
      {/* After the workspace: where drag regions overlap, the later one wins, and the sidebar and
          pane headers under it are drag regions. */}
      {!settingsOpen && !maximizedUtility && <WindowBrand />}
      <StatusBar />
      {fileQuickOpen && <FileQuickOpen />}
      {workbenchDialogOpen && <WorkbenchDialog />}
      {newMatterOpen && <NewMatterDialog />}
      <ProjectTrustDialog />
      <ConfirmDialog />
      {error && <ErrorToast message={error} />}
    </div>
  )
}
