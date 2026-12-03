import type { UtilityPanelKind } from './utility-panel-order'
import { conversationDraftVisible, focusSplitPane, openMatterWorkspace, openNewConversationDraft, openTerminalTab, resumeTerminalTab, setSection, setFileQuickOpen, setNewMatterOpen, setSettingsOpen, toggleFilesPanel, toggleSplit, toggleTerminalPanel, useCore, useSplitPanes } from './core-store'
import { NewMatterDialog } from './components/MatterBoard'
import { SavedWorkbench } from './components/SavedWorkbench'
import { MatterDetail } from './components/MatterDetail'
import './matter-workspace.css'
import { t, useLocale } from './i18n'
import { useEffect, useState } from 'react'
import { SettingsPage } from './components/SettingsPage'
import { ProjectTrustDialog } from './components/ProjectTrustDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ConversationList } from './components/ConversationList'
import { Sidebar } from './components/Sidebar'
import { ConversationView } from './components/ConversationView'
import { ConversationSplit } from './components/ConversationSplit'
import { ConversationDrafts } from './components/ConversationDrafts'
import { CallDock } from './components/StatusBar'
import { hasPrimaryModifier } from './shortcut-keys'
import { UtilityPanelDock } from './components/UtilityPanelDock'
import { FileQuickOpen } from './components/FileQuickOpen'
import { MobileDrawerNav, TopBar } from './components/TopBar'
import { NodesHubView } from './components/NodesHubView'
import { ErrorToast } from './components/ErrorToast'
import { WorkspaceDrawer } from './components/WorkspaceDrawer'
import { WorkbenchDialog } from './components/WorkbenchDialog'
import { usePreferences } from './preferences'
import { usePortPolling } from './port-state'
import { TabBar } from './components/TabBar'
import { WorkspaceTerminal } from './components/TerminalPanel'
import { OverviewView } from './components/OverviewView'
import { WorkspaceCanvas } from './components/WorkspaceCanvas'
import { workTabKey } from './workspace-tabs'
import { DeliveryView } from './components/DeliveryView'

function inTerminal(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.closest('.xterm') !== null
}

export function App() {
  useLocale((state) => state.locale)
  usePortPolling()
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 900px)')
    const close = () => setMobileDrawerOpen(false)
    mobile.addEventListener('change', close)
    return () => mobile.removeEventListener('change', close)
  }, [])
  const activeSpaceId = usePreferences(s => s.activeSpaceId)
  const activeTab = usePreferences(s => {
    const layout = s.workspaceTabs[activeSpaceId]
    return layout?.tabs.find(tab => workTabKey(tab) === layout.active)
  })
  const panesSupported = useCore(s => s.rpc?.features.includes('workspace-panes'))
  const section = useCore((s) => s.section)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const splitPanes = useSplitPanes()
  const showingDraft = useCore(conversationDraftVisible)
  const preparingMatter = useCore(s => Boolean(s.conversationDraftMatter))
  const selectedId = useCore(s => s.selectedMatterId)
  const terminalWorkTabId = useCore(s => s.terminalWorkTabId)
  const activeTerminalId = useCore(s => s.activeTerminalId)
  const error = useCore((s) => s.error)
  const newMatterOpen = useCore(s => s.newMatterOpen)
  const workbenchDialogOpen = useCore((s) => s.workbenchDialogOpen)
  const workspaceDrawerOpen = useCore(s => s.workspaceDrawerOpen)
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
  const terminalDockVisible = terminalPanelOpen && (section !== 'terminal' || terminalWorkTabId !== activeTerminalId || settingsOpen)
  const maximizedUtility: UtilityPanelKind | undefined = terminalDockVisible && terminalMaximized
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
        setFileQuickOpen(true, true)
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
      } else if (event.key === 'Escape' && useCore.getState().section === 'matters' && useCore.getState().selectedMatterId && !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"]'))) {
        const prefs = usePreferences.getState()
        setSection(prefs.workspaceTabs[prefs.activeSpaceId]?.page ?? 'overview')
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

  const content = settingsOpen ? <SettingsPage /> :
          section === 'matters' ? (
            selectedId ? <MatterDetail key={selectedId} id={selectedId} /> : <SavedWorkbench key={activeSpaceId} spaceId={activeSpaceId} onOpenMatter={openMatterWorkspace} />
          ) : section === 'overview' ? <OverviewView key={activeSpaceId} onOpenTerminal={(nodeId, cwd) => void openTerminalTab(nodeId, cwd)} onResumeTerminal={resumeTerminalTab} /> :
          section === 'delivery' ? <DeliveryView key={activeSpaceId} /> :
          section === 'nodes' ? <NodesHubView key={activeSpaceId} /> :
          section === 'terminal' && terminalWorkTabId ? <WorkspaceTerminal id={terminalWorkTabId} /> :
          showingDraft ? <ConversationDrafts /> :
          selectedConversationId ? (
            splitPanes ? <ConversationSplit panes={splitPanes} active={selectedConversationId} /> :
            <ConversationView key={selectedConversationId} id={selectedConversationId} />
          ) : (
            <div className="detail-empty">
              <button className="button" onClick={() => openNewConversationDraft()}>{t('ConversationDraft.newConversation')}</button>
            </div>
          )

  return (
    <div className="app">
      <TopBar drawerOpen={mobileDrawerOpen} onToggleDrawer={() => setMobileDrawerOpen(open => !open)} />
      <TabBar />
      {mobileDrawerOpen && (
        <div className="mobile-drawer-backdrop" onClick={() => setMobileDrawerOpen(false)} aria-hidden="true" />
      )}
      <main className="workspace" data-utility-maximized={maximizedUtility}>
        {((section === 'conversations' && !settingsOpen && !preparingMatter && !(activeTab?.kind === 'conversation' && activeTab.matterId && panesSupported)) || mobileDrawerOpen) && (
          <Sidebar hidden={sidebarHidden} drawer={mobileDrawerOpen} onDrawerClose={() => setMobileDrawerOpen(false)}>
            {mobileDrawerOpen && <MobileDrawerNav />}
            <ConversationList key={activeSpaceId} />
          </Sidebar>
        )}
        {activeTab && !settingsOpen && panesSupported ?
          <WorkspaceCanvas key={activeSpaceId + '/' + (activeTab.kind === 'conversation' ? activeTab.workspaceId ?? activeTab.id : activeTab.id)} tab={activeTab} spaceId={activeSpaceId}>{content}</WorkspaceCanvas>
          : content}
        {(portsPanelOpen || terminalDockVisible || filesPanelOpen) && (
          <UtilityPanelDock
            open={{ terminal: terminalDockVisible, ports: portsPanelOpen, files: filesPanelOpen }}
            maximized={maximizedUtility}
            order={utilityPanelOrder}
          />
        )}
      </main>
      <CallDock />
      {fileQuickOpen && <FileQuickOpen />}
      {workspaceDrawerOpen && <WorkspaceDrawer key={activeSpaceId} />}
      {workbenchDialogOpen && <WorkbenchDialog />}
      {newMatterOpen && <NewMatterDialog />}
      <ProjectTrustDialog />
      <ConfirmDialog />
      {error && <ErrorToast message={error} />}
    </div>
  )
}
