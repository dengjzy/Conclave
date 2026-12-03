import { usePreferences } from '../preferences'
import { getLocale, localized, t } from '../i18n'
import { useState } from 'react'
import { setAwakeMode, setSchedulesOpen, setSection, setSettingsOpen, toggleFilesPanel, togglePortsPanel, toggleTerminalPanel, useActiveSpace, useAwakeSupported, useCore, useSchedulesOpen, useSchedulesSupported, type ConnectionState } from '../core-store'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { CheckIcon, ClockIcon, CoffeeIcon, FolderIcon, GearIcon, PortsIcon, TerminalIcon } from './icons'
import { usePorts } from '../port-state'
import { UsageBar } from './UsageBar'
import { openRuns } from '../schedules'
import { Popover } from './Popover'
import { spaceNodes } from '../matter-board'

type ConnectionIssue = Exclude<ConnectionState, 'connected'>

const CONNECTION_LABEL: Record<ConnectionIssue, string> = localized(() => ({
  connecting: t('SettingsPage.connecting'),
  'waiting-for-core': t('SettingsPage.waitingForCoreToStart')
}))

const CONNECTION_HINT: Record<ConnectionIssue, string> = localized(() => ({
  connecting: t('StatusBar.connectingToConclaveCoreReconnectsAutomaticallyAfterDisconnection'),
  'waiting-for-core': t('StatusBar.noRunningConclaveCoreFoundStartPnpmDev')
}))

// Only interruptions need a status-bar indicator; healthy is the default.
function ConnectionStatus() {
  const connection = useCore((s) => s.connection)
  if (connection === 'connected') return null
  return (
    <span
      className="connection"
      data-state={connection}
      role="status"
      title={CONNECTION_HINT[connection]}
      aria-label={CONNECTION_HINT[connection]}
    >
      <span className="connection-dot" aria-hidden="true" />
      <span>{CONNECTION_LABEL[connection]}</span>
    </span>
  )
}

function SettingsButton() {
  const open = useCore((s) => s.settingsOpen)
  return (
    <button
      type="button"
      className="tool-button statusbar-settings"
      aria-label={t('StatusBar.settings')}
      aria-pressed={open}
      data-tooltip={t('StatusBar.settings_1935', { PRIMARY_KEY_LABEL: PRIMARY_KEY_LABEL })}
      data-tooltip-side="top-end"
      onClick={() => setSettingsOpen(!open)}
    >
      <GearIcon />
    </button>
  )
}

function FilesButton() {
  const open = useCore((s) => s.filesPanelOpen)
  return (
    <button
      type="button"
      className="tool-button statusbar-files"
      aria-label={t('FilesPanel.files')}
      aria-pressed={open}
      data-tooltip={`${open ? t('FilesPanel.hideFiles') : t('FilesPanel.files')} ${PRIMARY_KEY_LABEL}⇧E`}
      data-tooltip-side="top-end"
      onClick={toggleFilesPanel}
    >
      <FolderIcon />
      <span className="statusbar-label">{t('FilesPanel.files')}</span>
    </button>
  )
}

function TerminalButton() {
  const open = useCore((s) => s.terminalPanelOpen)
  const count = useCore((s) => s.terminals.length)
  return (
    <button
      type="button"
      className="tool-button statusbar-terminal"
      aria-label={t('SettingsPage.terminal')}
      aria-pressed={open}
      data-tooltip={open ? t('StatusBar.hideTerminalCtrl') : t('StatusBar.terminalCtrl')}
      data-tooltip-side="top-end"
      onClick={() => void toggleTerminalPanel()}
    >
      <TerminalIcon />
      <span className="statusbar-label">{t('Shell.summon')}</span>
      <span className="statusbar-count">({count})</span>
    </button>
  )
}

function PortsButton() {
  const supported = useCore((s) => s.rpc?.features.includes('ports') ?? false)
  const open = useCore((s) => s.portsPanelOpen)
  const count = usePorts((s) => s.list.ports.length)
  if (!supported) return null
  return (
    <button
      type="button"
      className="tool-button statusbar-ports"
      aria-label={t('PortsPanel.ports')}
      aria-pressed={open}
      data-tooltip={open ? t('PortsPanel.hidePorts') : t('StatusBar.manageDevelopmentServicePorts')}
      data-tooltip-side="top-end"
      onClick={togglePortsPanel}
    >
      <PortsIcon />
      <span className="statusbar-label">{t('PortsPanel.ports')}</span>
      {count > 0 && <span className="statusbar-count">({count})</span>}
    </button>
  )
}

const AWAKE_LABEL = localized(() => ({ on: t('SettingsPage.always'), auto: t('SettingsPage.whileAgentsWorkOrSchedulesArePending'), off: t('BackdropPicker.close') } as const))

function AwakeButton() {
  const supported = useAwakeSupported()
  const status = useCore((s) => s.awake)
  const [open, setOpen] = useState(false)
  if (!supported || !status) return null
  const reasons = [
    status.workingAgents > 0 && t('StatusBar.agentsWorking', { value1: status.workingAgents }),
    (status.scheduledRuns ?? 0) > 0 && t('StatusBar.schedulesPending', { value1: status.scheduledRuns })
  ].filter(Boolean).join('，')
  const detail = status.problem ?? (status.active ? t('StatusBar.keepingAwake', { value1: reasons ? ` · ${reasons}` : '' }) : t('StatusBar.keepAwake', { value1: AWAKE_LABEL[status.mode] }))
  return (
    <span className="menu-anchor statusbar-awake-anchor">
      <button
        type="button"
        className="tool-button statusbar-awake"
        aria-label={detail}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-active={status.active}
        data-tooltip={detail}
        data-tooltip-side="top-end"
        onClick={() => setOpen((value) => !value)}
      >
        <CoffeeIcon />
        <span className="statusbar-label">{t('StatusBar.awake')}</span>
        {status.active && <span className="awake-dot" aria-hidden="true" />}
      </button>
      {open && (
        <Popover label={t('SettingsPage.keepComputerAwake')} onClose={() => setOpen(false)}>
          <div className="menu-label">{t('SettingsPage.keepComputerAwake')}</div>
          {(['on', 'auto', 'off'] as const).map((mode) => (
            <button key={mode} type="button" className="menu-item" onClick={() => { void setAwakeMode(mode); setOpen(false) }}>
              <span>{AWAKE_LABEL[mode]}</span>
              <span className="menu-check">{status.mode === mode && <CheckIcon />}</span>
            </button>
          ))}
          {status.problem && <div className="menu-note">{status.problem}</div>}
        </Popover>
      )}
    </span>
  )
}

// What is scheduled to start later, and whether any of it failed: the way to the page that manages
// them. Shown while there is anything to show there.
function ScheduleButton() {
  const supported = useSchedulesSupported()
  // A routine's runs are the routine's, shown on its own page.
  const runs = useCore((s) => s.schedules).filter((run) => run.target.kind !== 'routine')
  const open = useSchedulesOpen()
  if (!supported || (runs.length === 0 && !open)) return null
  const waiting = openRuns(runs).length
  const failed = runs.filter((run) => run.status === 'failed').length
  return (
    <button
      type="button"
      className="tool-button statusbar-schedules"
      aria-label={[t('StatusBar.schedules', { waiting }), failed > 0 && t('StatusBar.failedToStart', { failed })].filter(Boolean).join(' ')}
      aria-pressed={open}
      data-tooltip={t('StatusBar.manageScheduledTasksAndConversations')}
      data-tooltip-side="top-end"
      onClick={() => setSchedulesOpen(!open)}
    >
      <ClockIcon />
      <span className="statusbar-label">{t('StatusBar.scheduleLabel')}</span>
      {waiting > 0 && <span className="statusbar-count">({waiting})</span>}
      {failed > 0 && <span className="statusbar-schedules-failed" title={t('StatusBar.failedToStart', { failed })}>!</span>}
    </button>
  )
}

export function CallDock() {
  const workspace = usePreferences(s => s.workspaceTabs[s.activeSpaceId]?.active)
  const roomActions = useCore(s => !s.settingsOpen && s.rpc?.features.includes('workspace-panes'))
  const dockOpen = useCore(s => s.terminalPanelOpen || s.filesPanelOpen || s.portsPanelOpen)
  const { space } = useActiveSpace()
  const nodes = spaceNodes(useCore(s => s.nodes), space.id)
  return (
    <footer className="statusbar" aria-label={t('Shell.dock')} data-testid="call-dock" data-dock-open={dockOpen || undefined}>
      <ConnectionStatus />
      {workspace && roomActions && <button type="button" className="tool-button statusbar-members" data-testid="workspace-dock-summon" aria-label={getLocale() === 'en' ? 'Summon a room member' : '点名房间成员'} onClick={() => window.dispatchEvent(new Event('conclave-room-summon'))}>@</button>}
      <TerminalButton />
      <button type="button" className="tool-button statusbar-nodes" onClick={() => setSection('nodes')}>{t('Shell.dockNodes', { count: nodes.length })}</button>
      <FilesButton />
      <PortsButton />
      <ScheduleButton />
      <AwakeButton />
      <UsageBar />
      <SettingsButton />
    </footer>
  )
}
