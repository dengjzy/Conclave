import { useEffect, useState } from 'react'
import { openWorkbenchDialog, openWorkspaceDrawer, switchSpace, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { CheckIcon, ChevronDownIcon, GearIcon } from './icons'
import { Popover } from './Popover'

export function WorkbenchSwitcher() {
  const { space } = useActiveSpace()
  const spaces = useCore((s) => s.spaces)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const change = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]')) return
      // Option changes the produced character on macOS; the number row still reports Digit1–9.
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? event.key
      if (!/^[1-9]$/.test(digit)) return
      const target = spaces[Number(digit) - 1]
      if (target) {
        event.preventDefault()
        switchSpace(target.id)
        setOpen(false)
      }
    }
    window.addEventListener('keydown', change)
    return () => window.removeEventListener('keydown', change)
  }, [spaces])
  return (
    <div className="menu-anchor workbench-switcher">
      <button className="workbench-switcher-trigger" type="button" data-testid="space-switcher" aria-haspopup="dialog" aria-expanded={open} aria-label={t('Workbench.switcherLabel')} onClick={() => setOpen(!open)}>
        <span className="workbench-switcher-label">{t('Shell.space')}</span>
        <strong title={space.name}>{space.name}</strong>
        <ChevronDownIcon />
      </button>
      {open && (
        <Popover label={t('Workbench.switcherLabel')} onClose={() => setOpen(false)}>
          <div role="menu">
            {spaces.map((row, i) => (
              <button key={row.id} data-sidebar-destination role="menuitemradio" aria-checked={row.id === space.id} className="menu-item" onClick={() => { switchSpace(row.id); setOpen(false) }}>
                {row.id === space.id && <CheckIcon />}
                <span>{row.name}</span>
                {i < 9 && <kbd>Alt+{i + 1}</kbd>}
              </button>
            ))}
            <div className="menu-separator" role="separator" />
            <button role="menuitem" className="menu-item" data-testid="space-configure" data-sidebar-destination onClick={() => { setOpen(false); openWorkspaceDrawer('space') }}>
              <GearIcon />
              {t('Drawer.configureCurrent')}
            </button>
            <button role="menuitem" className="menu-item" data-sidebar-destination data-testid="space-new" onClick={() => { setOpen(false); openWorkbenchDialog(null) }}>
              {t('Workbench.newSpace')}
            </button>
          </div>
        </Popover>
      )}
    </div>
  )
}
