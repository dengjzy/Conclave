import { describe, expect, it } from 'vitest'
import { exclusivePanels, type SidePanels } from './side-panels'

const closed: SidePanels = { terminalPanelOpen: false, conversationInspectorOpen: false, utilityPanelOrder: [] }

describe('exclusivePanels', () => {
  it('puts the inspectors away when the terminal opens', () => {
    const before = { ...closed, conversationInspectorOpen: true }
    expect(exclusivePanels({ ...before, terminalPanelOpen: true, utilityPanelOrder: ['terminal'] }, before)).toEqual({ conversationInspectorOpen: false })
  })

  it('puts the terminal away only when the conversation inspector opens', () => {
    const before: SidePanels = { ...closed, terminalPanelOpen: true, utilityPanelOrder: ['terminal'] }
    const expected = { terminalPanelOpen: false, utilityPanelOrder: [] }
    expect(exclusivePanels(before, before)).toBeNull()
    expect(exclusivePanels({ ...before, conversationInspectorOpen: true }, before)).toEqual(expected)
  })

  it('puts ports away with the terminal when an inspector opens', () => {
    const before: SidePanels = { ...closed, terminalPanelOpen: true, portsPanelOpen: true, utilityPanelOrder: ['ports', 'terminal'] }
    expect(exclusivePanels({ ...before, conversationInspectorOpen: true }, before)).toEqual({ terminalPanelOpen: false, portsPanelOpen: false, utilityPanelOrder: [] })
  })

  it('treats the files panel as the terminal: either it or an inspector', () => {
    const inspector = { ...closed, conversationInspectorOpen: true }
    expect(exclusivePanels({ ...inspector, filesPanelOpen: true, utilityPanelOrder: ['files'] }, inspector)).toEqual({ conversationInspectorOpen: false })
    const files: SidePanels = { ...closed, filesPanelOpen: true, utilityPanelOrder: ['files'] }
    expect(exclusivePanels({ ...files, conversationInspectorOpen: true }, files)).toEqual({ terminalPanelOpen: false, filesPanelOpen: false, utilityPanelOrder: [] })
  })

  it('changes nothing when nothing opens, or the other side is already away', () => {
    const terminal = { ...closed, terminalPanelOpen: true }
    expect(exclusivePanels(terminal, terminal)).toBeNull()
    expect(exclusivePanels(terminal, closed)).toBeNull()
    expect(exclusivePanels({ ...closed, conversationInspectorOpen: true }, closed)).toBeNull()
    expect(exclusivePanels(closed, { ...closed, conversationInspectorOpen: true })).toBeNull()
  })
})
