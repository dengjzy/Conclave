import type { UtilityPanelKind } from './utility-panel-order'
import { conversationDraftVisible, openConversationDraft, selectTabIndex, setFileQuickOpen, setSettingsOpen, toggleFilesPanel, toggleLiveGrid, toggleTerminalPanel, useCore, useOpenTabs } from './core-store'
import { useLocale } from './i18n'
import { useEffect, useState } from 'react'
import { SettingsPage } from './components/SettingsPage'
import { ProjectTrustDialog } from './components/ProjectTrustDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ConversationList } from './components/ConversationList'
import { Sidebar } from './components/Sidebar'
import { ConversationView } from './components/ConversationView'
import { LineMonitorGrid } from './components/LineMonitorGrid'
import { LineTabBar } from './components/LineTabBar'
import { ConversationDrafts } from './components/ConversationDrafts'
import { StatusFooter } from './components/StatusBar'
import { hasPrimaryModifier } from './shortcut-keys'
import { UtilityPanelDock } from './components/UtilityPanelDock'
import { FileQuickOpen } from './components/FileQuickOpen'
import { TopBar } from './components/TopBar'
import { LineBranchMap } from './components/LineBranchMap'
import { NodesHubView } from './components/NodesHubView'
import { ErrorToast } from './components/ErrorToast'
import { usePreferences } from './preferences'
import { usePortPolling } from './port-state'

const MOBILE_VIEWPORT = '(max-width: 900px)'

function inTerminal(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.closest('.xterm') !== null
}

export function App() {
  useLocale((state) => state.locale)
  usePortPolling()
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(() => window.matchMedia?.(MOBILE_VIEWPORT).matches ?? false)
  useEffect(() => {
    const mobile = window.matchMedia?.(MOBILE_VIEWPORT)
    if (!mobile) return
    const onChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches)
      setMobileDrawerOpen(false)
    }
    mobile.addEventListener('change', onChange)
    setIsMobile(mobile.matches)
    return () => mobile.removeEventListener('change', onChange)
  }, [])
  const activeSpaceId = usePreferences(s => s.activeSpaceId)
  const section = useCore(s => s.section)
  const selectedConversationId = useCore(s => s.selectedConversationId)
  const openTabs = useOpenTabs()
  const liveGridOpen = useCore(s => s.liveGridOpen)
  const showingDraft = useCore(conversationDraftVisible)
  const error = useCore(s => s.error)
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
  const showingLines = section === 'conversations' && !settingsOpen
  const drawerVisible = showingLines && isMobile && mobileDrawerOpen
  const inlineFooter = showingLines && !sidebarHidden && (!isMobile || drawerVisible)
  useEffect(() => { if (!showingLines) setMobileDrawerOpen(false) }, [showingLines])
  const maximizedUtility: UtilityPanelKind | undefined = terminalPanelOpen && terminalMaximized
    ? 'terminal'
    : portsPanelOpen && portsMaximized
      ? 'ports'
      : filesPanelOpen && filesMaximized
        ? 'files'
        : undefined

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' && document.querySelector('[role="dialog"]:not([data-drawer]), [role="menu"]')) return
      if (event.key === 'Escape' && mobileDrawerOpen) {
        event.preventDefault()
        setMobileDrawerOpen(false)
        return
      }
      const plain = hasPrimaryModifier(event) && !event.shiftKey && !event.altKey
      if (plain && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        event.stopPropagation()
        openConversationDraft()
        return
      }
      if (plain && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        event.stopPropagation()
        setFileQuickOpen(true, true)
        return
      }

      const state = useCore.getState()
      const inLines = state.section === 'conversations' && !state.settingsOpen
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
      } else if (plain && inLines && event.key >= '1' && event.key <= '9' && event.key.length === 1 && selectTabIndex(Number(event.key) - 1)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (plain && event.key === '\\' && inLines) {
        event.preventDefault()
        event.stopPropagation()
        toggleLiveGrid()
      } else if (event.key === 'Escape' && useCore.getState().settingsOpen) {
        setSettingsOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [mobileDrawerOpen])

  // Ctrl+` everywhere, as in VS Code. Caught before the focused terminal sees it, which would
  // otherwise send the shell a NUL.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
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

  const content = settingsOpen ? <SettingsPage />
    : section === 'map' ? <LineBranchMap key={activeSpaceId} />
    : section === 'nodes' ? <NodesHubView key={activeSpaceId} />
    : showingLines && liveGridOpen ? <LineMonitorGrid />
    : showingDraft ? <ConversationDrafts />
    : selectedConversationId ? (
      <ConversationView key={selectedConversationId} id={selectedConversationId} />
    ) : null

  return (
    <div className="app">
      <TopBar drawerOpen={drawerVisible} onToggleDrawer={() => setMobileDrawerOpen(open => !open)} />
      {drawerVisible && (
        <div className="mobile-drawer-backdrop" onClick={() => setMobileDrawerOpen(false)} aria-hidden="true" />
      )}
      <main className="workspace" data-utility-maximized={maximizedUtility}>
        {showingLines && (
          <Sidebar hidden={sidebarHidden} drawer={drawerVisible} onDrawerClose={() => setMobileDrawerOpen(false)}>
            <ConversationList key={activeSpaceId} />
            {inlineFooter && <StatusFooter variant="sidebar" />}
          </Sidebar>
        )}
        {showingLines ? <div className="line-workspace">
          {!liveGridOpen && (openTabs.length > 0 || sidebarHidden) && <LineTabBar tabs={openTabs} />}
          {content}
        </div> : content}
        {(portsPanelOpen || terminalPanelOpen || filesPanelOpen) && (
          <UtilityPanelDock
            open={{ terminal: terminalPanelOpen, ports: portsPanelOpen, files: filesPanelOpen }}
            maximized={maximizedUtility}
            order={utilityPanelOrder}
          />
        )}
      </main>
      {!inlineFooter && <StatusFooter variant="corner" />}
      {fileQuickOpen && <FileQuickOpen />}
      <ProjectTrustDialog />
      <ConfirmDialog />
      {error && <ErrorToast message={error} />}
    </div>
  )
}
