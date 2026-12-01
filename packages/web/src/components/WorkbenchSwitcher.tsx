import { useEffect, useState } from 'react'
import { openWorkbenchDialog, switchSpace, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { CheckIcon, ChevronDownIcon, GearIcon, PlusIcon } from './icons'
import { Popover } from './Popover'

export function WorkbenchSwitcher() {
  const { space } = useActiveSpace()
  const spaces = useCore(s => s.spaces)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const change = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !/^[1-9]$/.test(event.key) || document.querySelector('dialog[open]')) return
      const target = spaces[Number(event.key) - 1]
      if (target) { event.preventDefault(); switchSpace(target.id); setOpen(false) }
    }
    window.addEventListener('keydown', change)
    return () => window.removeEventListener('keydown', change)
  }, [spaces])
  return <div className="workbench-switcher"><div className="menu-anchor workbench-switcher-anchor">
    <button className="workbench-switcher-trigger" data-testid="space-switcher" aria-expanded={open} aria-label={t('Workbench.switcherLabel')} onClick={() => setOpen(!open)}>
      <strong>{space.name}</strong><ChevronDownIcon />
    </button>
    {open && <Popover label={t('Workbench.switcherLabel')} onClose={() => setOpen(false)}><div role="menu">
      {spaces.map((row, i) => <button key={row.id} data-sidebar-destination role="menuitemradio" aria-checked={row.id === space.id} className="menu-item" onClick={() => { switchSpace(row.id); setOpen(false) }}>
        {row.id === space.id && <CheckIcon />}<span>{row.name}</span>{i < 9 && <kbd>Alt+{i + 1}</kbd>}
      </button>)}
      <button role="menuitem" className="menu-item" data-sidebar-destination data-testid="space-new" onClick={() => { setOpen(false); openWorkbenchDialog(null) }}><PlusIcon />{t('Workbench.newSpace')}</button>
    </div></Popover>}
  </div>
  <button className="icon-button" data-sidebar-destination aria-label={t('Workbench.configureSpace')} onClick={() => openWorkbenchDialog(space.id)}><GearIcon /></button></div>
}
