import { t } from '../i18n'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { setPreference, usePreferences } from '../preferences'
import { clampSidebarWidth, DEFAULT_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, SIDEBAR_WIDTH_STEP, sidebarMaxWidth } from '../sidebar-width'

export function Sidebar({ hidden, drawer, onDrawerClose, children }: {
  hidden: boolean
  drawer?: boolean
  onDrawerClose?: () => void
  children: ReactNode
}) {
  const saved = usePreferences((p) => p.sidebarWidth)
  const [dragged, setDragged] = useState<number | null>(null)
  const sidebar = useRef<HTMLDivElement>(null)
  // Where on the edge it was grabbed, so a click without a move leaves the width as it is.
  const grab = useRef(0)
  const width = dragged ?? saved
  const dragging = dragged !== null
  // What shows: a small window caps the saved width (styles.css does the same as it resizes).
  const shown = clampSidebarWidth(width, window.innerWidth)

  useEffect(() => {
    if (!drawer) return
    const opener = document.activeElement
    sidebar.current?.querySelector<HTMLElement>('button')?.focus()
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus() }
  }, [drawer])

  useEffect(() => {
    if (!dragging) {
      return
    }
    document.body.classList.add('side-panel-resizing')
    return () => document.body.classList.remove('side-panel-resizing')
  }, [dragging])

  const pointerOffset = (event: PointerEvent<HTMLDivElement>) => event.clientX - (sidebar.current?.getBoundingClientRect().left ?? 0)
  const commit = () => {
    if (dragged !== null) {
      setPreference('sidebarWidth', dragged)
    }
    setDragged(null)
  }
  const stopDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    commit()
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === 'ArrowLeft' ? shown - SIDEBAR_WIDTH_STEP :
      event.key === 'ArrowRight' ? shown + SIDEBAR_WIDTH_STEP :
      event.key === 'Home' ? MIN_SIDEBAR_WIDTH :
      event.key === 'End' ? sidebarMaxWidth(window.innerWidth) :
      null
    if (next === null) {
      return
    }
    event.preventDefault()
    setPreference('sidebarWidth', clampSidebarWidth(next, window.innerWidth))
  }

  return (
    <div
      ref={sidebar}
      className="sidebar"
      hidden={hidden && !drawer}
      role={drawer ? 'dialog' : 'complementary'}
      aria-label={drawer ? t('MobileNav.menu') : t('TopBar.conversations')}
      aria-modal={drawer || undefined}
      data-drawer={drawer ? 'open' : undefined}
      style={{ '--sidebar-width': `${width}px` }}
      onClick={(e) => {
        if (drawer && e.target instanceof Element && e.target.closest('[data-sidebar-destination], .conversation-row[data-conversation-id], .sidebar-add')) {
          onDrawerClose?.()
        }
      }}
      onKeyDown={e => {
        if (!drawer || e.key !== 'Tab') return
        const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, [tabindex="0"]')]
          .filter(item => item.tabIndex >= 0 && item.getClientRects().length > 0)
        const edge = e.shiftKey ? items[0] : items.at(-1)
        if (edge && document.activeElement === edge) {
          e.preventDefault()
          const next = e.shiftKey ? items.at(-1) : items[0]
          next?.focus()
        }
      }}
    >
      {children}
      <div
        className="sidebar-resizer"
        data-dragging={dragging}
        role="separator"
        aria-label={t('Sidebar.resizeSidebar')}
        aria-orientation="vertical"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={sidebarMaxWidth(window.innerWidth)}
        aria-valuenow={shown}
        aria-valuetext={t('Sidebar.sidebarWidthPixels', { shown: shown })}
        title={t('Sidebar.dragToResizeDoubleClickToReset')}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => setPreference('sidebarWidth', DEFAULT_SIDEBAR_WIDTH)}
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return
          }
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          grab.current = pointerOffset(event) - shown
          setDragged(shown)
        }}
        onPointerMove={(event) => dragging && setDragged(clampSidebarWidth(pointerOffset(event) - grab.current, window.innerWidth))}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
        onLostPointerCapture={commit}
      />
    </div>
  )
}
