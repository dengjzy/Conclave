import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AGENT_KINDS, agentDescriptor, agentReadiness, agentVersionDrift, type AgentCliInstallation, type AgentCliStatus, type Environment, type AgentKind, type DetectedAgent, type EnvironmentCheck, type AgentSmokeTestReport } from '@conclave/protocol'
import { refreshAgentCli, upgradeAgentCli, upgradeAllAgentClis, cancelAgentCliUpgrade, selectConversation, installAgentCli, refreshEnvironment, runSmokeTest, showTerminal, useActiveSpace, useCore } from '../core-store'
import { cliStatusText, cliErrorText, cliBackendOutdated, cliChannelText } from '../agent-cli-text'
import { checkStatusText } from '../environment-text'
import { agentLabel } from '../labels'
import { setPreference, usePreferences } from '../preferences'
import { AgentCliLogViewer } from './AgentCliLogViewer'
import { CopyButton } from './CopyButton'
import { AgentIcon, RefreshIcon } from './icons'
import { Segmented, Toggle } from './SettingsControls'
import { agentReadinessText } from '../agent-readiness-text'
import { localNodeLabel, spaceNodes, useCoreNodes } from '../workspace-nodes'
import { isMaintenanceTerminal } from '../terminal-visibility'

// Turning one off takes it out of every choice of agent for new work; the last one on stays on.
function setEnabled(kind: AgentKind, enabled: boolean): void {
  const { disabledAgents } = usePreferences.getState()
  setPreference('disabledAgents', enabled ? disabledAgents.filter((each) => each !== kind) : [...new Set([...disabledAgents, kind])])
}

// What to type to put it right, copyable: an install for one that is not there, a sign-in for one
// with no account.
function Fix({ label, command }: { label: string; command: string }) {
  return (
    <p className="environment-fix">
      <span>{label}</span>
      <code>{command}</code>
      <CopyButton text={command} label={t('InstalledAgentsSettings.copyCommand')} />
    </p>
  )
}

function busyPhase(status?: AgentCliStatus): boolean {
  return status?.phase === 'checking' || status?.phase === 'starting' || status?.phase === 'running'
}

function updateAvailable(status?: AgentCliStatus): status is AgentCliStatus & { latestVersion: string } {
  return Boolean(status?.canUpgrade && status.availability === 'available' && status.latestVersion && !cliBackendOutdated(status.error))
}

function useAgentUpgradeLog(kind: AgentKind, nodeId: string, status?: AgentCliStatus) {
  const terminal = useCore(s => s.terminals.find(each => each.id === status?.terminalId && (each.nodeId ?? 'local') === nodeId && !each.nodeOffline))
  const logId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const phase = status?.phase
  const terminalId = status?.terminalId
  const prior = useRef({ phase, terminalId })
  useEffect(() => {
    const previous = prior.current
    prior.current = { phase, terminalId }
    if (terminalId && (phase === 'error' || phase === 'unchanged') && previous.phase && phase !== previous.phase &&
        (previous.phase === 'starting' || previous.phase === 'running' || terminalId !== previous.terminalId)) setExpandedId(terminalId)
  }, [phase, terminalId])
  const expanded = terminal !== undefined && expandedId === terminal.id
  return {
    button: terminal && <button type="button" className="button ghost small" ref={toggle} aria-expanded={expanded}
      aria-controls={expanded ? logId : undefined} data-testid={`agent-cli-log-toggle-${kind}`}
      onClick={() => setExpandedId(expanded ? null : terminal.id)}>{t(expanded ? 'agentCli.hideLog' : 'agentCli.output')}</button>,
    viewer: expanded && <AgentCliLogViewer id={logId} key={terminal.sessionId} terminal={terminal} collapse={() => {
      setExpandedId(null)
      toggle.current?.focus()
    }} />
  }
}

function AgentRow({ kind, check, environment, status, nodeId, enabled, last, smokeReport }: {
  kind: AgentKind; check: EnvironmentCheck; environment: Environment; status?: AgentCliStatus;
  nodeId: string; enabled: boolean; last: boolean; smokeReport?: AgentSmokeTestReport;
}) {
  const labelId = useId()
  const local = nodeId === 'local'
  const { space } = useActiveSpace()
  const readiness = agentReadiness(kind, environment, [])
  const version = status?.currentVersion ?? check.version ?? (check.status === 'unknown' ? t('InstalledAgentsSettings.versionUnknown') : null)
  const compat = check.compatibility ?? agentVersionDrift(kind, check.version)
  const log = useAgentUpgradeLog(kind, nodeId, status)
  const conversations = useCore(s => s.conversations)
  const blockers = status?.blockers.length ? Object.values(conversations).filter(each =>
    (each.nodeId ?? 'local') === nodeId && (!each.spaceId || each.spaceId === space.id) && each.sessionId && status.blockers.includes(each.sessionId)) : []
  const [opening, setOpening] = useState(false)
  const busy = opening || busyPhase(status)
  const running = status?.phase === 'starting' || status?.phase === 'running'
  const upgrade = async () => {
    if (busy) return
    setOpening(true)
    try { await upgradeAgentCli(kind, nodeId) } finally { setOpening(false) }
  }
  const backendOutdated = cliBackendOutdated(status?.error ?? null)
  const canUpgradeInApp = Boolean(status?.canUpgrade && !backendOutdated)
  const upgradeCommand = status?.upgradeCommand
  const path = status?.path ?? check.path
  const where = [cliChannelText(status?.channel), path].filter(Boolean).join(' · ')
  const signInNeeded = readiness.state === 'needs-account' || readiness.state === 'needs-provider' || readiness.state === 'unknown-auth' || readiness.state === 'authorize-on-use'
  const activity = status && (status.phase !== 'idle' || status.error) && !backendOutdated
    ? running && status.currentVersion && status.latestVersion
      ? t('agentCli.runningTo', { from: status.currentVersion, to: status.latestVersion })
      : status.error ? cliErrorText(status.error) : cliStatusText(status)
    : opening ? t('agentCli.starting') : null
  return (
    <div className="settings-row agent-row" data-off={!enabled || undefined} data-testid={`installed-agent-${kind}`}>
      <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={kind} /></span>
      <div className="settings-row-text">
        <div className="agent-row-head">
          <span id={labelId} className="settings-row-label">{agentLabel(kind)}</span>
          {version && <span className="agent-row-version mono">{version}</span>}
          {compat.state === 'newer-unverified' && <span className="agent-row-pill agent-compat-pill" title={t('InstalledAgentsSettings.compatHint')}>
            {t('InstalledAgentsSettings.newerUnverified', { version: `v${compat.verifiedVersion.replace(/^v/i, '')}` })}
          </span>}
          {status?.appVersion && <span className="agent-row-version mono">App {status.appVersion}</span>}
          {!enabled && <span className="agent-row-pill">{t('InstalledAgentsSettings.disabled')}</span>}
          {enabled && readiness.state !== 'ready' && <span className="environment-pill" data-level="warning">{agentReadinessText(readiness, kind)}</span>}
          {!busy && updateAvailable(status) && (
            <button type="button" className="button small agent-row-action" onClick={() => void upgrade()}>
              {t('agentCli.updateToTarget', { version: `v${status.latestVersion.replace(/^v/i, '')}` })}
            </button>
          )}
          {!busy && canUpgradeInApp && status?.channel === 'native' && status.availability === 'managed' && (
            <button type="button" className="button small agent-row-action" onClick={() => void upgrade()}>{t('agentCli.checkUpgrade')}</button>
          )}
          {activity && <span className="agent-row-activity" role="status" data-busy={busy || undefined}>{activity}</span>}
          {log.button}
          {running && <button type="button" className="button ghost small" onClick={() => void cancelAgentCliUpgrade(kind, nodeId)}>{t('agentCli.cancel')}</button>}
          {blockers.map(conversation => (
            <button key={conversation.id} type="button" className="button ghost small" onClick={() => selectConversation(conversation.id)}>
              {t('agentCli.openConversation', { title: conversation.title })}
            </button>
          ))}
        </div>
        {log.viewer}
        {smokeReport && (
          <div className="agent-smoke-summary">
            {smokeReport.checks.map((chk) => (
              <span key={chk.id} className="agent-smoke-pill" data-status={chk.status} title={chk.message}>
                <span className="agent-smoke-dot" />
                <span className="agent-smoke-name">{chk.name}</span>
              </span>
            ))}
          </div>
        )}
        {check.status === 'unknown' && <p className="settings-row-description">{tr('InstalledAgentsSettings.checkWhetherTheCliCanStart', { value1: checkStatusText(check), value2: agentDescriptor(kind, getLocale()).environment.outdated?.hint ?? '' })}</p>}
        {signInNeeded && <Fix label={t('InstalledAgentsSettings.signIn')} command={agentDescriptor(kind, getLocale()).environment.signIn} />}
        <details className="agent-cli-details">
          <summary>{t('InstalledAgentsSettings.details')}</summary>
          {where && <p className="settings-row-description mono agent-row-where" title={where}>{where}</p>}
          {check.signedIn === null && !signInNeeded && <p className="settings-row-description">{t('InstalledAgentsSettings.signInUnknown')}</p>}
          {status?.phase === 'idle' && status.availability !== 'current' && !updateAvailable(status) && !status.error && (
            <p className="settings-row-description">{cliStatusText(status)}</p>
          )}
          {!canUpgradeInApp && upgradeCommand && <Fix label={t('agentCli.upgradeUnavailableInApp')} command={upgradeCommand} />}
          {status?.mendCommand && status.mendCommand !== upgradeCommand && <Fix label={t('agentCli.repairCommand')} command={status.mendCommand} />}
        </details>
      </div>
      {local && <div className="settings-row-control">
        <Toggle
          labelId={labelId}
          checked={enabled}
          disabled={enabled && last}
          title={enabled && last ? t('InstalledAgentsSettings.keepAtLeastOneAgentEnabled') : undefined}
          onChange={(next) => setEnabled(kind, next)}
        />
      </div>}
    </div>
  )
}

// One Conclave can run but this machine does not have: dimmed, with what to type to install it.
function MissingAgentRow({ kind, nodeId, scan, installation, status }: { kind: AgentKind; nodeId: string; scan: Environment; installation?: AgentCliInstallation; status?: AgentCliStatus }) {
  const log = useAgentUpgradeLog(kind, nodeId, status)
  const environment = agentDescriptor(kind, getLocale()).environment
  // An installation is offered without the application too, for a runtime Conclave downloads itself.
  const appFound = scan.detectedAgents?.some(each => each.id === kind && each.locations.some(location => location.source === 'application')) ?? false
  const [opening, setOpening] = useState(false)
  const terminal = useCore((s) => installation ? s.terminals.findLast(each => (each.nodeId ?? 'local') === nodeId && !each.conversationId && each.command === installation.command &&
    !isMaintenanceTerminal(each, s.agentCli, s.agentCliByNode)) : undefined)
  const running = terminal && !terminal.exited
  const failed = terminal?.exited && terminal.exitCode !== 0
  const install = async () => {
    if (opening) return
    if (running) { showTerminal(terminal.id); return }
    setOpening(true)
    try { await installAgentCli(kind, nodeId) } finally { setOpening(false) }
  }
  return (
    <div className="settings-row agent-row" data-off>
      <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={kind} /></span>
      <div className="settings-row-text">
        <div className="agent-row-head">
          <span className="settings-row-label">{agentLabel(kind)}</span>
          <span className="agent-row-pill">{environment.missing?.status ?? (appFound ? t('InstalledAgentsSettings.cliNotFound') : t('AgentPicker.notInstalled'))}</span>
          {log.button}
        </div>
        {log.viewer}
        <p className="settings-row-description">{environment.missing?.hint ?? (appFound ? t('InstalledAgentsSettings.appDetectedInstallItsCliToUseIt', { value1: agentLabel(kind) }) : environment.role)}</p>
        {!installation && <Fix label={t('InstalledAgentsSettings.install')} command={environment.install} />}
        {installation && (
          <div className="agent-install-actions">
            <button type="button" className="button" disabled={opening} onClick={() => void install()}>
              {opening ? t('InstalledAgentsSettings.openingTerminal') : running ? t('InstalledAgentsSettings.viewInstallationProgress') : failed ? t('InstalledAgentsSettings.retryInstallation') : t('InstalledAgentsSettings.installInTerminal')}
            </button>
            {terminal?.exited && <button type="button" className="button ghost" onClick={() => showTerminal(terminal.id)}>{t('InstalledAgentsSettings.viewInstallationOutput')}</button>}
            {terminal?.exited && <span className="settings-row-description">{failed ? t('InstalledAgentsSettings.installationFailedExitCodeReviewOutputAndRetry', { value1: terminal.exitCode ?? t('InstalledAgentsSettings.unknown') }) : t('InstalledAgentsSettings.installationCommandFinishedIfCliIsStillMissing')}</span>}
          </div>
        )}
        {installation && (
          <details className="agent-cli-details">
            <summary>{t('InstalledAgentsSettings.details')}</summary>
            <Fix label={t('agentCli.orRunInTerminal')} command={installation.command} />
          </details>
        )}
      </div>
    </div>
  )
}

function DetectedAgentRow({ agent }: { agent: DetectedAgent }) {
  const cli = agent.cliCheck
  let cliLabel = t('InstalledAgentsSettings.appFoundAgentCommandNotFound')
  if (cli?.status === 'responded') cliLabel = t('InstalledAgentsSettings.commandResponded', { value1: cli.version ? ` · ${cli.version}` : t('InstalledAgentsSettings.versionNotRecognized') })
  else if (cli?.reason === 'windows-shim') cliLabel = t('InstalledAgentsSettings.commandFoundCannotVerifyVersionThroughWindowsCommand')
  else if (cli?.reason === 'probe-failed') cliLabel = t('InstalledAgentsSettings.commandFoundVersionCheckFailedMayNotStart')
  else if (agent.locations.some((location) => location.source === 'cli')) cliLabel = t('InstalledAgentsSettings.commandFoundVersionNotVerified')
  return (
    <div className="settings-row agent-row">
      <span className="agent-row-icon" aria-hidden="true"><AgentIcon agent={null} /></span>
      <div className="settings-row-text">
        <div className="agent-row-head">
          <span className="settings-row-label">{agent.name}</span>
          <span className="agent-row-pill">{t('InstalledAgentsSettings.notSupportedYet')}</span>
        </div>
        <p className="settings-row-description">{cliLabel}</p>
        {agent.locations.map(({ source, path }) => (
          <p key={`${source}:${path}`} className="settings-row-description mono agent-row-where" title={path}>
            {source === 'cli' ? t('chatTools.command') : t('InstalledAgentsSettings.app')} · {path}
          </p>
        ))}
      </div>
    </div>
  )
}

function Group({ title, count, folded = false, children }: { title: string; count: number; folded?: boolean; children: ReactNode }) {
  if (count === 0) return null
  if (folded) return (
    <details className="agent-group">
      <summary className="agent-group-head">
        <span className="agent-group-title">{title}</span>
        <span className="agent-list-count">{count}</span>
      </summary>
      {children}
    </details>
  )
  return (
    <div className="agent-group">
      <div className="agent-group-head">
        <span className="agent-group-title">{title}</span>
        <span className="agent-list-count">{count}</span>
      </div>
      {children}
    </div>
  )
}

export function InstalledAgentsSettings() {
  const nodeId = useCore(s => s.settingsAgentNodeId)
  const supported = useCore(s => s.rpc?.features.includes('node-agent-cli-maintenance') ?? false)
  const { space } = useActiveSpace()
  const online = spaceNodes(useCoreNodes(), space.id)
  const selected = useCore(s => s.nodes.find(node => node.id === nodeId && node.transport.kind === 'core' &&
    (node.allowedSpaces === null || node.allowedSpaces.includes(space.id))))
  const labelId = useId()
  const local = nodeId === 'local'
  const onlineSelected = online.some(node => node.id === nodeId)
  const options = [
    { value: 'local', label: localNodeLabel() },
    ...(supported ? online.map(node => ({ value: node.id, label: node.label })) : []),
    ...(!local && !onlineSelected && selected ? [{ value: selected.id, label: selected.label }] : [])
  ]
  return (
    <div className="agent-list">
      {(options.length > 1 || !local) && <div className="agent-node-switcher" data-testid="agent-node-switcher">
        <span id={labelId} className="visually-hidden">{t('InstalledAgentsSettings.executionNode')}</span>
        <Segmented labelId={labelId} value={nodeId} options={options} onChange={id => useCore.setState({ settingsAgentNodeId: id })} />
      </div>}
      {local || (supported && onlineSelected)
        ? <AgentInventory key={nodeId} nodeId={nodeId} spaceId={space.id} />
        : <p className="settings-row-description agent-list-note" role="status">{t('InstalledAgentsSettings.nodeUnavailable')}</p>}
    </div>
  )
}

function AgentInventory({ nodeId, spaceId }: { nodeId: string; spaceId: string }) {
  const local = nodeId === 'local'
  const rpc = useCore(s => s.rpc)
  const environment = useCore(s => local ? s.environment : s.environmentByNode[nodeId])
  const installationSupported = !local || (rpc?.features.includes('agent-cli-installation') ?? false)
  const maintenanceSupported = !local || (rpc?.features.includes('agent-cli-maintenance') ?? false)
  const cliStatuses = useCore(s => local ? s.agentCli : s.agentCliByNode[nodeId])
  useEffect(() => {
    if (!rpc) return
    if (!local) void refreshEnvironment(nodeId)
    if (maintenanceSupported) void refreshAgentCli(undefined, false, nodeId)
  }, [rpc, local, nodeId, spaceId, maintenanceSupported])
  const disabled = usePreferences(s => s.disabledAgents)
  const [checking, setChecking] = useState(false)
  const [smokeReports, setSmokeReports] = useState<Record<string, AgentSmokeTestReport>>({})
  const [doctorRunning, setDoctorRunning] = useState(false)
  const [upgrading, setUpgrading] = useState(false)
  const checkOf = (kind: AgentKind) => environment?.checks.find((each) => each.tool === kind)
  const found = AGENT_KINDS.flatMap((kind) => {
    const check = checkOf(kind)
    return check && check.status !== 'missing' ? [{ kind, check }] : []
  })
  const missing = AGENT_KINDS.filter((kind) => checkOf(kind)?.status === 'missing')
  const other = environment?.detectedAgents?.filter((agent) => !AGENT_KINDS.some((kind) => kind === agent.id)) ?? []
  const enabledCount = found.filter(({ kind }) => !disabled.includes(kind)).length
  const upgradable = found.filter(({ kind }) => maintenanceSupported && updateAvailable(cliStatuses?.[kind])).map(({ kind }) => kind)
  const updating = found.some(({ kind }) => busyPhase(cliStatuses?.[kind]))
  const upgradeAll = async () => {
    setUpgrading(true)
    try { await upgradeAllAgentClis(upgradable, nodeId) } finally { setUpgrading(false) }
  }
  const recheck = async () => {
    setChecking(true)
    try {
      await Promise.all([refreshEnvironment(nodeId), ...(maintenanceSupported ? [refreshAgentCli(undefined, true, nodeId)] : [])])
    } finally {
      setChecking(false)
    }
  }
  const onRunDoctor = async () => {
    setDoctorRunning(true)
    try {
      const res = await runSmokeTest()
      if (res?.reports) {
        const map: Record<string, AgentSmokeTestReport> = {}
        for (const rep of res.reports) {
          map[rep.agent] = rep
        }
        setSmokeReports(map)
      }
    } finally {
      setDoctorRunning(false)
    }
  }
  return (
    <>
      <div className="agent-list-actions">
        <button type="button" className="button primary agent-list-refresh" data-testid="agents-check-updates" onClick={() => void recheck()} disabled={!rpc || checking}>
          <RefreshIcon />
          {checking ? t('agentCli.checking') : t('agentCli.check')}
        </button>
        {upgradable.length > 0 && <button type="button" className="button" disabled={checking || upgrading || updating} onClick={() => void upgradeAll()}>
          {t('agentCli.upgradeAll', { count: upgradable.length })}
        </button>}
        {local && rpc?.features.includes('environment') && <button type="button" className="button ghost agent-list-doctor" onClick={() => void onRunDoctor()} disabled={doctorRunning}>
          {doctorRunning ? t('InstalledAgentsSettings.testingSmoke') : t('InstalledAgentsSettings.smokeTest')}
        </button>}
      </div>
      {!environment && <p className="settings-row-description agent-list-note">{t('InstalledAgentsSettings.notScannedYet')}</p>}
      {maintenanceSupported && found.some(({ kind }) => cliBackendOutdated(cliStatuses?.[kind]?.error ?? null)) && (
        <div className="agent-cli-notice" role="status">
          <p className="settings-row-description">{t('agentCli.backendNotice')}</p>
          <details className="agent-cli-details">
            <summary>{t('InstalledAgentsSettings.details')}</summary>
            <p className="settings-row-description">{t('agentCli.backendNoticeDetails')}</p>
          </details>
        </div>
      )}
      {environment && <Group title={t('InstalledAgentsSettings.installed')} count={found.length}>
        {found.map(({ kind, check }) => (
          <AgentRow key={kind} kind={kind} check={check} environment={environment} status={maintenanceSupported ? cliStatuses?.[kind] : undefined} nodeId={nodeId}
            enabled={!local || !disabled.includes(kind)} last={enabledCount <= 1} smokeReport={smokeReports[kind]} />
        ))}
      </Group>}
      {environment && <Group title={t('InstalledAgentsSettings.availableToInstall')} count={missing.length} folded={found.length > 0}>
        {missing.map((kind) => <MissingAgentRow key={kind} kind={kind} nodeId={nodeId} scan={environment} status={maintenanceSupported ? cliStatuses?.[kind] : undefined} installation={installationSupported ? environment.cliInstallations?.find((each) => each.agent === kind) : undefined} />)}
      </Group>}
      <Group title={t('InstalledAgentsSettings.notSupportedYet')} count={other.length}>
        <p className="settings-row-description agent-list-note">{t('InstalledAgentsSettings.foundOnThisComputerButCannotRunIn')}</p>
        {other.map((agent) => <DetectedAgentRow key={agent.id} agent={agent} />)}
      </Group>
      {environment && (
        <details className="environment-search-path">
          <summary>{tr('InstalledAgentsSettings.conclaveSearchesTheseDirectoriesForCommands', { value1: environment.searchPath.length })}</summary>
          <p className="settings-row-description">{t('InstalledAgentsSettings.pathUsedByCoreAndAgentsPlusCommon')}</p>
          <ul className="mono">
            {environment.searchPath.map((dir) => (
              <li key={dir}>{dir}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
