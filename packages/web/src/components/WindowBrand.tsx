import { t } from '../i18n'
import { useEffect } from 'react'
import { setPreference, usePreferences } from '../preferences'
import { hasPrimaryModifier, PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { SidebarIcon } from './icons'

export function toggleSidebar(): void {
  setPreference('sidebarHidden', !usePreferences.getState().sidebarHidden)
}

export function ConversationSidebarToggle() {
  const hidden = usePreferences((s) => s.sidebarHidden)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (hasPrimaryModifier(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') {
        event.preventDefault()
        event.stopPropagation()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

  const label = hidden ? t('WindowBrand.expandSidebar') : t('WindowBrand.collapseSidebar')
  return (
    <button
      type="button"
      className="icon-button topbar-sidebar-toggle"
      aria-label={label}
      aria-pressed={!hidden}
      title={`${label} (${PRIMARY_KEY_LABEL}B)`}
      onClick={toggleSidebar}
    >
      <SidebarIcon />
    </button>
  )
}
