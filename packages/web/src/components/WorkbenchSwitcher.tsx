import { useCallback, useEffect, useMemo, useState } from 'react'
import { getLocale, t } from '../i18n'
import { openWorkbenchDialog, switchSpace, useActiveSpace, useCore } from '../core-store'
import { computeSpaceBadges, resolveSpaceTemplate } from '../workbench-filter'
import { CheckIcon, ChevronDownIcon, GearIcon, LockIcon, PlusIcon } from './icons'
import { Popover } from './Popover'

export function WorkbenchSwitcher() {
  const spaces = useCore((s) => s.spaces)
  const templates = useCore((s) => s.templates)
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const workbenchesSupported = useCore((s) => s.rpc === null || s.rpc.features.includes('workbenches'))
  const { space: activeSpace, template: activeTemplate } = useActiveSpace()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])

  const badges = useMemo(
    () => computeSpaceBadges(spaces, tasks, conversations),
    [spaces, tasks, conversations]
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const digit = Number(event.key)
      if (!Number.isInteger(digit) || digit < 1 || digit > 9) return
      const target = useCore.getState().spaces[digit - 1]
      if (!target) return
      event.preventDefault()
      switchSpace(target.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (!workbenchesSupported) return null

  const templateTitle = getLocale() === 'en' && activeTemplate.nameEn ? activeTemplate.nameEn : activeTemplate.name
  const otherAttention = Object.values(badges).reduce(
    (sum, b) => (b.spaceId === activeSpace.id ? sum : sum + b.attentionCount),
    0
  )
  const otherRunning = Object.values(badges).reduce(
    (sum, b) => (b.spaceId === activeSpace.id ? sum : sum + b.runningCount),
    0
  )

  return (
    <div className="workbench-switcher" role="region" aria-label={t('Workbench.switcherLabel')}>
      <span className="menu-anchor workbench-switcher-anchor">
        <button
          type="button"
          className="workbench-switcher-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('Workbench.switcherLabel')}
          onClick={(event) => {
            event.stopPropagation()
            setOpen((current) => !current)
          }}
        >
          <span className="workbench-switcher-dot" data-running={otherRunning > 0 || undefined} aria-hidden="true" />
          <span className="workbench-switcher-main">
            <span className="workbench-switcher-name">{activeSpace.name}</span>
            {!activeTemplate.builtin && (
              <span className="workbench-switcher-template">{templateTitle}</span>
            )}
          </span>
          {otherAttention > 0 && (
            <span
              className="workbench-switcher-badge"
              title={t('Workbench.attentionBadge', { count: otherAttention })}
            >
              {otherAttention}
            </span>
          )}
          <ChevronDownIcon />
        </button>

        {open && (
          <Popover label={t('Workbench.switcherLabel')} onClose={close}>
            <div className="workbench-menu" role="menu">
              {spaces.map((space, index) => {
                const selected = space.id === activeSpace.id
                const tmpl = resolveSpaceTemplate(space, templates)
                const tmplLabel = getLocale() === 'en' && tmpl.nameEn ? tmpl.nameEn : tmpl.name
                const badge = badges[space.id]
                const attention = badge?.attentionCount ?? 0
                const running = badge?.runningCount ?? 0
                return (
                  <button
                    key={space.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    className="menu-item workbench-menu-item"
                    onClick={() => {
                      close()
                      switchSpace(space.id)
                    }}
                  >
                    <span className="workbench-menu-check" aria-hidden="true">
                      {selected && <CheckIcon />}
                    </span>
                    <span className="workbench-menu-body">
                      <span className="workbench-menu-title">
                        <span>{space.name}</span>
                        {space.privacyBadgeOnly && (
                          <span className="workbench-privacy-icon" title={t('Workbench.privacyLocked')}>
                            <LockIcon />
                          </span>
                        )}
                      </span>
                      <span className="workbench-menu-sub">{tmplLabel}</span>
                    </span>
                    <span className="workbench-menu-meta">
                      {running > 0 && (
                        <span className="workbench-live-pill" title={t('Workbench.runningBadge', { count: running })}>
                          {running}
                        </span>
                      )}
                      {attention > 0 && (
                        <span className="workbench-wait-pill" title={t('Workbench.attentionBadge', { count: attention })}>
                          {attention}
                        </span>
                      )}
                      {index < 9 && <kbd className="workbench-shortcut">{`Alt+${index + 1}`}</kbd>}
                    </span>
                  </button>
                )
              })}
              <div className="menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close()
                  openWorkbenchDialog(activeSpace.id)
                }}
              >
                <GearIcon />
                <span className="menu-item-title">{t('Workbench.configureSpace')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  close()
                  openWorkbenchDialog(null)
                }}
              >
                <PlusIcon />
                <span className="menu-item-title">{t('Workbench.newSpace')}</span>
              </button>
            </div>
          </Popover>
        )}
      </span>

      <button
        type="button"
        className="icon-button sidebar-tool workbench-config-btn"
        aria-label={t('Workbench.configureSpace')}
        data-tooltip={t('Workbench.configureSpace')}
        onClick={(event) => {
          event.stopPropagation()
          openWorkbenchDialog(activeSpace.id)
        }}
      >
        <GearIcon />
      </button>
    </div>
  )
}
