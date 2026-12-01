import type { UtilityPanelKind } from './utility-panel-order'

export type SidePanels = {
  terminalPanelOpen: boolean
  portsPanelOpen?: boolean
  filesPanelOpen?: boolean
  conversationInspectorOpen: boolean
  utilityPanelOrder: UtilityPanelKind[]
}

// A utility panel and the conversation inspector share the same side of the window.
export function exclusivePanels(next: SidePanels, previous: SidePanels): Partial<SidePanels> | null {
  const dockOpened = (next.terminalPanelOpen && !previous.terminalPanelOpen) || (next.portsPanelOpen && !previous.portsPanelOpen) || (next.filesPanelOpen && !previous.filesPanelOpen)
  const inspectorOpened = next.conversationInspectorOpen && !previous.conversationInspectorOpen
  if (dockOpened) {
    return next.conversationInspectorOpen ? { conversationInspectorOpen: false } : null
  }
  if (inspectorOpened && (next.terminalPanelOpen || next.portsPanelOpen || next.filesPanelOpen)) {
    return { terminalPanelOpen: false, ...(next.portsPanelOpen ? { portsPanelOpen: false } : {}), ...(next.filesPanelOpen ? { filesPanelOpen: false } : {}), utilityPanelOrder: [] }
  }
  return null
}
