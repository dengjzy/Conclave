import { useLayoutEffect, useRef, useState } from 'react'
import {
  closeWorkspaceDrawer, openWorkspaceDrawer, setSettingsOpen, useActiveSpace, useCore, type WorkspaceDrawerSection
} from '../core-store'
import { t, tr } from '../i18n'
import { hasPrimaryModifier } from '../shortcut-keys'
import { NodeSettings, ResourceSettings, WorkflowSettings } from './WorkflowSettings'
import { WorkbenchForm } from './WorkbenchForm'
import { ExternalIcon } from './icons'
import './workspace-drawer.css'

const sections = ['workflow', 'space', 'resources'] as const

export function WorkspaceDrawer() {
  const { space } = useActiveSpace()
  const section = useCore(s => s.workspaceDrawerSection)
  const error = useCore(s => s.error)
  const dialog = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)
  const [visited, setVisited] = useState<WorkspaceDrawerSection[]>([section])
  useLayoutEffect(() => {
    const opener = document.activeElement
    const panel = dialog.current
    panel?.showModal()
    return () => {
      panel?.close()
      const trigger = opener instanceof HTMLElement && opener !== document.body && opener.isConnected
        ? opener : document.querySelector<HTMLElement>('[data-testid="open-workspace-drawer"]')
      trigger?.focus({ preventScroll: true })
    }
  }, [])
  const select = (next: WorkspaceDrawerSection) => {
    setVisited(previous => previous.includes(next) ? previous : [...previous, next])
    openWorkspaceDrawer(next)
  }
  const openGlobal = () => setSettingsOpen(true)
  return (
    <dialog ref={dialog} className="workspace-drawer" data-testid="workspace-drawer" aria-labelledby="workspace-drawer-title"
      onCancel={event => { event.preventDefault(); closeWorkspaceDrawer() }}
      onPointerDown={event => { backdropPress.current = event.target === event.currentTarget }}
      onClick={event => { if (event.target === event.currentTarget && backdropPress.current) closeWorkspaceDrawer() }}
      onKeyDown={event => {
        if (hasPrimaryModifier(event.nativeEvent) && !event.altKey && !event.shiftKey && event.key === ',') {
          event.preventDefault()
          openGlobal()
        }
      }}>
      <div className="workspace-drawer-frame">
        <header className="workspace-drawer-header">
          <div className="workspace-drawer-heading">
            <h2 id="workspace-drawer-title">{tr('Drawer.title', { name: space.name, separator: <span className="workspace-title-dot">·</span> })}</h2>
            <button className="button ghost workspace-drawer-close" data-testid="drawer-close" type="button" onClick={closeWorkspaceDrawer}>
              <kbd>Esc</kbd> {t('BackdropPicker.close')}
            </button>
          </div>
          <div className="workspace-drawer-navigation">
            <div role="tablist" aria-labelledby="workspace-drawer-title" onKeyDown={event => {
              const index = sections.indexOf(section)
              const next = event.key === 'ArrowRight' ? sections[(index + 1) % sections.length] :
                event.key === 'ArrowLeft' ? sections[(index + sections.length - 1) % sections.length] :
                event.key === 'Home' ? sections[0] : event.key === 'End' ? sections.at(-1) : undefined
              if (!next) return
              event.preventDefault()
              select(next)
              document.getElementById('drawer-tab-' + next)?.focus()
            }}>
              {sections.map(tab => <button key={tab} id={'drawer-tab-' + tab} data-testid={'drawer-tab-' + tab}
                type="button" role="tab" aria-selected={tab === section} tabIndex={tab === section ? 0 : -1}
                aria-controls={'drawer-panel-' + tab} onClick={() => select(tab)}>{t(`Drawer.${tab}`)}</button>)}
            </div>
            <button type="button" data-testid="drawer-tab-global" onClick={openGlobal}>{t('SettingsPage.globalPreferences')} <ExternalIcon /></button>
          </div>
        </header>
        {error && <p className="workspace-drawer-error" role="alert">{error}</p>}
        {sections.map(tab => <section key={tab} role="tabpanel" id={'drawer-panel-' + tab}
          aria-labelledby={'drawer-tab-' + tab} hidden={tab !== section} className="workspace-drawer-content">
          {(visited.includes(tab) || tab === section) && (tab === 'workflow' ? <><NodeSettings drawer /><WorkflowSettings drawer /></> :
            tab === 'resources' ? <ResourceSettings /> : <div className="space-form"><WorkbenchForm existing={space} inline /></div>)}
        </section>)}
      </div>
    </dialog>
  )
}
