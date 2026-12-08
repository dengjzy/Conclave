import { UsageSettings } from './UsageSettings'
import { localized, messageSearchText, t, tr, useLocale } from '../i18n'
import type { WireUsage } from '@conclave/protocol'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { AGENT_KINDS, agentDescriptor, agentModeText, PROTOCOL_VERSION, quickModel, UNATTENDED_MODES, type AgentKind } from '@conclave/protocol'
import packageJson from '../../package.json'
import { perform, setAwakeMode, setChatSettings, setSettingsOpen, useAwakeSupported, useCore, useChatCommandsSupported, useMcpServersSupported, useModelProvidersSupported, useSessionImportSupported, useAccountsSupported, useProjectConfigEditSupported, useSkillsSupported, useWireLogSupported } from '../core-store'
import { setPreference, usePreferences } from '../preferences'
import { UNATTENDED_LABEL } from '../schedules'
import { detectedAgents, useInstalledAgents } from '../installed-agents'
import { useAgentCatalog } from '../agent-models'
import { ChatPicker } from './ChatPicker'
import { PluginSettings } from './PluginSettings'
import { InstalledAgentsSettings } from './InstalledAgentsSettings'
import { agentLabel } from '../labels'
import { appVersion, canNotify } from '../desktop-bridge'
import { formatBytes } from '../wire-entries'
import {
  AgentIcon,
  ArrowLeftIcon,
  BellIcon,
  BugIcon,
  ChatIcon,
  ContrastIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  InfoIcon,
  PlugIcon,
  CloudIcon,
  PersonIcon,
  DownloadIcon,
  PuzzleIcon,
  SearchIcon,
  SparkIcon,
  LockIcon,
  BoltIcon,
  RobotIcon,
  PulseIcon,
  TerminalIcon
} from './icons'
import { ChatCommandSettings } from './ChatCommandSettings'
import { SkillsSettingsSection } from './SkillsSettingsSection'
import { McpSettingsSection } from './McpSettingsSection'
import { SessionImportSettings } from './SessionImportSettings'
import { ModelProviderSettings } from './ModelProviderSettings'
import { AgentAccountSettings } from './AgentAccountSettings'
import { CopyButton } from './CopyButton'
import { checkStatusText, GIT_INSTALL_HINT } from '../environment-text'
import { projectName } from './ProjectPicker'
import { Segmented, SettingsGroup, SettingsRow, Stepper, Toggle } from './SettingsControls'
import { SupportSettings } from './SupportSettings'
import { ProjectConfigDialog, projectConfigSummary } from './ProjectConfigDialog'
import { AppearanceSettings } from './AppearanceSettings'
import { SchedulesPanel } from './SchedulesPanel'
import { DashboardPanel } from './DashboardPanel'
import './settings-page.css'

function NotificationSettings() {
  const notifications = usePreferences((s) => s.notifications)
  if (!canNotify()) return <></>
  return (
    <SettingsRow
      label={t('SettingsPage.systemNotifications')}
      description={t('SettingsPage.whenTheWindowIsInTheBackgroundNotify')}
      control={(labelId) => <Toggle labelId={labelId} checked={notifications} onChange={(next) => setPreference('notifications', next)} />}
    />
  )
}

// The model one agent does small jobs with: its cheapest by default, which the first option names, or
// one the user picked from its catalog.
function QuickModelPicker({ agent }: { agent: AgentKind }) {
  const catalog = useAgentCatalog(agent, true)
  const picked = usePreferences((s) => s.quickModels[agent]) ?? ''
  const cheapest = quickModel(agentDescriptor(agent).quickModels, catalog)
  const cheapestLabel = catalog?.models.find((model) => model.id === cheapest)?.label ?? (catalog === undefined ? '…' : t('ChatPicker.defaultModel'))
  const options = [
    { value: '', label: t('SettingsPage.automatic', { cheapestLabel: cheapestLabel }), description: t('SettingsPage.cheapestSmallModel') },
    ...(catalog?.models ?? []).map((model) => ({ value: model.id, label: model.label, description: model.description || undefined })),
    // Keep a missing pick visible so it can be changed; core uses the cheapest model instead.
    ...(picked && !catalog?.models.some((model) => model.id === picked)
      ? [{ value: picked, label: catalog ? t('SettingsPage.unavailableUsingAutomatic', { picked: picked, cheapestLabel: cheapestLabel }) : picked }]
      : [])
  ]
  return (
    <span className="quick-model">
      <AgentIcon agent={agent} />
      <span className="quick-model-agent">{agentLabel(agent)}</span>
      <ChatPicker
        label={t('SettingsPage.modelForQuickTasks', { value1: agentLabel(agent) })}
        value={picked}
        placeholder={t('SettingsPage.automatic_1569')}
        placement="below"
        align="end"
        options={options}
        onChange={(value) => {
          const { [agent]: _gone, ...rest } = usePreferences.getState().quickModels
          setPreference('quickModels', value ? { ...rest, [agent]: value } : rest)
          if (useCore.getState().chatSettings?.titleModels !== undefined) {
            void setChatSettings({ titleModels: usePreferences.getState().quickModels })
          }
        }}
      />
    </span>
  )
}

function AgentSettings() {
  return (
    <SettingsGroup>
      <InstalledAgentsSettings />
    </SettingsGroup>
  )
}

// What the run rows need from core; with none of them there is no 运行 section.
function useRunSettingsShown(): boolean {
  const awakeSupported = useAwakeSupported()
  const awake = useCore((s) => s.awake)
  const chatSettings = useCore((s) => s.chatSettings)
  return chatSettings?.maxConcurrentAgents !== undefined || Boolean(chatSettings?.agentConcurrency) || (awakeSupported && Boolean(awake))
}

function RunSettings() {
  const awakeSupported = useAwakeSupported()
  const awake = useCore((s) => s.awake)
  const chatSettings = useCore((s) => s.chatSettings)
  // Turned off still counts: its limit holds once it is back on.
  const found = detectedAgents(useCore((s) => s.environment))
  const [perAgentOpen, setPerAgentOpen] = useState(false)
  const concurrency = chatSettings?.agentConcurrency
  return (
    <>
      {chatSettings?.maxConcurrentAgents !== undefined && (
        <SettingsRow
          label={t('SettingsPage.maximumConcurrentAgents')}
          description={t('SettingsPage.atTheLimitNewConversationsMustWaitAnd')}
          control={(labelId) => (
            <Stepper labelId={labelId} value={chatSettings.maxConcurrentAgents ?? 20} min={1} max={50} unit={t('SettingsPage.items')} onChange={(maxConcurrentAgents) => void setChatSettings({ maxConcurrentAgents })} />
          )}
        />
      )}
      {/* One row per agent makes a long page; folded, the current limits still read at a glance. */}
      {concurrency && found.length > 0 && (
        <SettingsRow
          label={t('SettingsPage.perAgentLimits')}
          description={found.map((agent) => `${agentLabel(agent)} ${concurrency[agent] ?? 6}`).join(' · ')}
          control={() => (
            <button type="button" className="button ghost" aria-expanded={perAgentOpen} onClick={() => setPerAgentOpen(!perAgentOpen)}>
              {t(perAgentOpen ? 'ChatPlan.collapse' : 'SettingsPage.adjust')}
            </button>
          )}
        />
      )}
      {concurrency && perAgentOpen && found.map((agent) => (
        <SettingsRow
          key={agent}
          label={t('SettingsPage.concurrency', { value1: agentLabel(agent) })}
          control={(labelId) => (
            <Stepper labelId={labelId} value={concurrency[agent] ?? 6} min={1} max={50} unit={t('SettingsPage.items')} onChange={(count) => void setChatSettings({ agentConcurrency: { [agent]: count } })} />
          )}
        />
      ))}
      {awakeSupported && awake && (
        <SettingsRow
          label={t('SettingsPage.keepComputerAwake')}
          description={t('SettingsPage.agentsWaitingForYourInputDoNotPrevent')}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={awake.mode}
              onChange={(mode) => void setAwakeMode(mode)}
              options={[
                { value: 'on', label: t('SettingsPage.always') },
                { value: 'auto', label: t('SettingsPage.whileAgentsWorkOrSchedulesArePending') },
                { value: 'off', label: t('common.off') }
              ]}
            />
          )}
        />
      )}
    </>
  )
}

const INHERIT_PERMISSION = '__inherit__'

function PermissionSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const globalDefault = usePreferences((s) => s.globalDefaultPermission)
  const agentDefaults = usePreferences((s) => s.agentDefaultPermissions)
  const installed = useInstalledAgents()
  const locale = useLocale((s) => s.locale)
  const unattendedTitleId = useId()
  const globalLabel = t('SettingsPage.permissionGlobalDefault')
  const hasOverrides = Object.keys(agentDefaults).length > 0

  const changeAgentMode = (agent: AgentKind, next: string) => {
    const overrides = { ...usePreferences.getState().agentDefaultPermissions }
    if (next === INHERIT_PERMISSION) delete overrides[agent]
    else overrides[agent] = next
    setPreference('agentDefaultPermissions', overrides)
  }

  return (
    <>
      <section className="settings-card permissions-card" aria-label={globalLabel}>
        <div data-tone={globalDefault === 'bypass' ? 'bypass' : undefined}>
          <SettingsRow
            label={globalLabel}
            description={t('SettingsPage.defaultPermissionModeDescription')}
            control={(labelId) => (
              <Segmented
                labelId={labelId}
                value={globalDefault}
                onChange={(mode: typeof globalDefault) => setPreference('globalDefaultPermission', mode)}
                options={[
                  { value: 'auto', label: t('SettingsPage.permissionAuto') },
                  { value: 'acceptEdits', label: t('SettingsPage.permissionAcceptEdits') },
                  { value: 'ask', label: t('SettingsPage.permissionAsk') },
                  { value: 'plan', label: t('SettingsPage.permissionPlan') },
                  { value: 'bypass', label: t('SettingsPage.permissionBypass') }
                ]}
              />
            )}
          />
        </div>
        <div className="permissions-agent-list">
          <div className="permissions-agent-list-header">
            <h3 className="permissions-section-title">{t('SettingsPage.permissionPerAgent')}</h3>
            {hasOverrides && (
              <button type="button" className="link-button permissions-reset" onClick={() => setPreference('agentDefaultPermissions', {})}>
                {t('SettingsPage.permissionResetAll')}
              </button>
            )}
          </div>
          {installed.map((agent) => {
            const desc = agentDescriptor(agent)
            const override = agentDefaults[agent]
            const supportedModes = [...new Set([...desc.startModes, ...(desc.capabilities.autoMode ? ['auto' as const] : []), ...(desc.capabilities.bypass ? ['bypass' as const] : [])])]
            const inheritedMode = supportedModes.includes(globalDefault) ? globalDefault
              : globalDefault === 'auto' && supportedModes.includes('acceptEdits') ? 'acceptEdits'
              : desc.defaultStartMode
            const effectiveMode = supportedModes.find((mode) => mode === override) ?? inheritedMode
            const effectiveText = agentModeText(agent, effectiveMode, locale)
            const label = agentLabel(agent)
            return (
              <div key={agent} className="permissions-agent-row" data-override={Boolean(override) || undefined}>
                <div className="permissions-agent-info">
                  <span className="permissions-agent-icon"><AgentIcon agent={agent} /></span>
                  <div>
                    <div className="permissions-agent-title">
                      <strong>{label}</strong>
                      {override && <span className="permissions-override-badge">{t('SettingsPage.permissionCustom')}</span>}
                    </div>
                    <span className="settings-row-description">{effectiveText?.description ?? ''}</span>
                  </div>
                </div>
                <div className="permissions-agent-control">
                  <ChatPicker
                    size="large"
                    placement="below"
                    align="end"
                    label={label}
                    value={override ?? INHERIT_PERMISSION}
                    placeholder={effectiveText?.label ?? effectiveMode}
                    tone={effectiveMode === 'bypass' ? 'bypass' : effectiveMode === 'plan' ? 'plan' : undefined}
                    options={[
                      {
                        value: INHERIT_PERMISSION,
                        label: t('SettingsPage.permissionFollowGlobal', { mode: agentModeText(agent, inheritedMode, locale)?.label ?? inheritedMode }),
                        description: t('SettingsPage.permissionFollowGlobalHint')
                      },
                      ...supportedModes.map((mode) => {
                        const text = agentModeText(agent, mode, locale)
                        return { value: mode, label: text?.label ?? mode, description: text?.description }
                      })
                    ]}
                    onChange={(next) => changeAgentMode(agent, next)}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </section>
      {(chatSettings?.unattendedMode || chatSettings?.readHistory !== undefined) && (
        <section className="settings-card permissions-card" aria-labelledby={unattendedTitleId}>
          <h3 id={unattendedTitleId} className="permissions-section-title permissions-card-title">{t('SettingsPage.permissionUnattendedGroup')}</h3>
          {chatSettings?.unattendedMode && (
            <SettingsRow
              label={t('SettingsPage.scheduledRunPermissions')}
              description={t('SettingsPage.scheduledTasksAndConversationsStartUnattendedInThis')}
              control={(labelId) => (
                <Segmented
                  labelId={labelId}
                  value={chatSettings.unattendedMode ?? 'acceptEdits'}
                  onChange={(unattendedMode) => void setChatSettings({ unattendedMode })}
                  options={UNATTENDED_MODES.map((value) => ({ value, label: UNATTENDED_LABEL[value] }))}
                />
              )}
            />
          )}
          {chatSettings?.readHistory !== undefined && (
            <SettingsRow
              label={t('SettingsPage.letAgentsReadYourConclaveRecords')}
              description={t('SettingsPage.agentsCanListAndReadYourConversationsTasks')}
              control={(labelId) => (
                <Toggle labelId={labelId} checked={chatSettings.readHistory ?? true} onChange={(next) => void setChatSettings({ readHistory: next })} />
              )}
            />
          )}
        </section>
      )}
    </>
  )
}

function ConversationSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const installed = useInstalledAgents()
  return (
    <>
      {chatSettings && (
        <SettingsRow
          label={t('SettingsPage.suggestNextStepsAfterEachTurn')}
          description={t('SettingsPage.predictYourNextMessageInGrayAfterEach')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={chatSettings.promptSuggestions} onChange={(next) => void setChatSettings({ promptSuggestions: next })} />
          )}
        />
      )}
      <SettingsRow
        label={t('SettingsPage.modelForQuickTasks_1609')}
        description={t('SettingsPage.useThisAgentSModelForTranslationCommit')}
        control={() => (
          <span className="quick-models">
            {installed.map((agent) => <QuickModelPicker key={agent} agent={agent} />)}
          </span>
        )}
      />
    </>
  )
}

function ProjectSettings() {
  const connected = useCore((s) => s.connection === 'connected')
  const [projects, setProjects] = useState<string[] | null>(null)

  useEffect(() => {
    if (connected) {
      void perform((rpc) => rpc.call('projects.recent', {})).then((recent) => setProjects(recent ?? []))
    }
  }, [connected])

  const forget = async (projectPath: string) => {
    if (await perform((rpc) => rpc.call('projects.forget', { path: projectPath }))) {
      setProjects((current) => current?.filter((entry) => entry !== projectPath) ?? null)
    }
  }

  if (!connected) {
    return <p className="settings-empty">{t('ChatCommandSettings.connectToConclaveCoreToView')}</p>
  }
  if (projects === null) {
    return <p className="settings-empty">{t('DashboardPanel.loading')}</p>
  }
  if (projects.length === 0) {
    return <p className="settings-empty">{t('SettingsPage.noRecentProjectsProjectsAddedToTasksOr')}</p>
  }
  return (
    <>
      <p className="settings-note">{t('SettingsPage.projectConfigurationIsStoredInConclaveProjectJson')}</p>
      <ul className="settings-project-list">
        {projects.map((projectPath) => <ProjectRow key={projectPath} projectPath={projectPath} onForget={() => void forget(projectPath)} />)}
      </ul>
    </>
  )
}

// What a project's config holds, in a few words; asked of core when the row shows and after a save.
function ProjectRow({ projectPath, onForget }: { projectPath: string; onForget: () => void }) {
  const editable = useProjectConfigEditSupported()
  const rpc = useCore((s) => s.rpc)
  const [summary, setSummary] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [reads, setReads] = useState(0)
  useEffect(() => {
    if (!rpc || !editable) return
    let current = true
    rpc.call('projects.config', { path: projectPath }).then(
      (info) => { if (current) setSummary(info ? projectConfigSummary(info.config) : null) },
      () => { if (current) setSummary(t('SettingsPage.invalidFormat')) }
    )
    return () => { current = false }
  }, [rpc, editable, projectPath, reads])
  return (
    <li className="settings-project">
      <span className="settings-project-name">{projectName(projectPath)}</span>
      <span className="settings-project-path mono" title={projectPath}>
        {projectPath}
      </span>
      {summary && <span className="settings-project-config muted">{summary}</span>}
      {editable && <button type="button" className="button" onClick={() => setEditing(true)}>{t('ProjectConfigDialog.projectConfiguration')}</button>}
      <button type="button" className="button" onClick={onForget}>{t('ChatQuoteCards.remove')}</button>
      {editing && <ProjectConfigDialog projectPath={projectPath} onClose={() => setEditing(false)} onSaved={() => setReads((count) => count + 1)} />}
    </li>
  )
}

// Read when the section opens and after each change: the wire log grows while agents run.
function DebugSettings() {
  const rpc = useCore((s) => s.rpc)
  const wireLog = useCore((s) => s.chatSettings?.wireLog ?? false)
  const [usage, setUsage] = useState<WireUsage | null>(null)
  const [clearing, setClearing] = useState(false)
  useEffect(() => {
    if (!rpc) return
    let current = true
    void rpc.call('debug.wireUsage', {}).then((found) => { if (current) setUsage(found) }, () => {})
    return () => { current = false }
  }, [rpc, wireLog])
  const clear = async () => {
    if (!rpc || clearing) return
    setClearing(true)
    const left = await perform((connection) => connection.call('debug.clearWire', {}))
    if (left) setUsage(left)
    setClearing(false)
  }
  return (
    <>
      <SettingsRow
        label={t('SettingsPage.recordRawAgentTraffic')}
        description={t('SettingsPage.recordEveryIncomingAndOutgoingLineIncludingStderr')}
        control={(labelId) => <Toggle labelId={labelId} checked={wireLog} onChange={(next) => void setChatSettings({ wireLog: next })} />}
      />
      <SettingsRow
        label={t('SettingsPage.alreadyRecorded')}
        description={t('SettingsPage.storedInConclaveSessionsSessionWireUpTo', { value1: usage ? t('SettingsPage.segmentsTotal', { value1: usage.files, value2: formatBytes(usage.bytes) }) : '' })}
        control={() => (
          <button type="button" className="button" disabled={clearing || !usage || usage.files === 0} onClick={() => void clear()}>{t('SettingsPage.deleteAll')}</button>
        )}
      />
    </>
  )
}

const CONNECTION_TEXT = localized(() => ({ connected: t('SettingsPage.connected'), connecting: t('SettingsPage.connecting'), 'waiting-for-core': t('SettingsPage.waitingForCoreToStart') } as const))

// Not an agent, but every task needs it for its worktree: what core found, and how to install it.
function GitRow() {
  const git = useCore((s) => s.environment?.checks.find((check) => check.tool === 'git'))
  if (!git) return null
  const missing = git.status === 'missing'
  return (
    <SettingsRow
      label="Git"
      description={missing ? t('SettingsPage.eachTaskRunsInItsOwnWorktreeWhich') : (git.path ?? undefined)}
      control={() => (
        <span className="git-status">
          <span className="environment-pill" data-level={missing ? 'danger' : 'ok'}>{checkStatusText(git)}</span>
          {missing && (
            <span className="environment-fix">
              <code>{GIT_INSTALL_HINT()}</code>
              <CopyButton text={GIT_INSTALL_HINT()} label={t('InstalledAgentsSettings.copyCommand')} />
            </span>
          )}
        </span>
      )}
    />
  )
}

function AboutSettings() {
  const connection = useCore((s) => s.connection)
  // What runs, not what the renderer was built from: a beta build sets its own version.
  const [version, setVersion] = useState(packageJson.version)
  useEffect(() => {
    void appVersion().then((running) => { if (running) setVersion(running) })
  }, [])
  return (
    <>
      <SettingsRow label={t('SettingsPage.desktopVersion')} control={() => <span className="mono">{version}</span>} />
      <SettingsRow label={t('SettingsPage.protocolVersion')} control={() => <span className="mono">{PROTOCOL_VERSION}</span>} />
      <SettingsRow
        label="Conclave core"
        control={() => (
          <span className="connection" data-state={connection}>
            <span className="connection-dot" aria-hidden="true" />
            {CONNECTION_TEXT[connection]}
          </span>
        )}
      />
      <GitRow />
    </>
  )
}

type Section = {
  id: string
  group: string
  title: string
  description: string
  keywords: readonly string[]
  Icon: () => ReactElement
  Body: () => ReactElement
  // Its body is titled cards of its own (SettingsGroup), not rows for the page to put in one.
  grouped?: true
}

function ShortcutsSettings() {
  const shortcuts = [
    ['ConversationDraft.newConversation', `${PRIMARY_KEY_LABEL}N`], ['Shell.command', `${PRIMARY_KEY_LABEL}K`],
    ['LineShell.liveGrid', `${PRIMARY_KEY_LABEL}\\`], ['LineShell.switchTab', `${PRIMARY_KEY_LABEL}1–9`], ['LineShell.terminal', 'Ctrl+`'], ['LineShell.settings', `${PRIMARY_KEY_LABEL},`]
  ] as const
  return <>{shortcuts.map(([label, key]) => <SettingsRow key={label} label={t(label)} control={() => <kbd>{key}</kbd>} />)}</>
}

const SECTIONS: readonly Section[] = localized(() => ([
  {
    id: 'appearance',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.appearance'),
    description: t('SettingsPage.colorsChatAndTerminalDisplay'),
    keywords: ['language', 'locale', 'English', '简体中文', '语言', t('language.interfaceLanguage'), t('SettingsPage.theme'), t('SettingsPage.light'), t('SettingsPage.dark'), t('SettingsPage.system'), t('SettingsPage.colors'), t('SettingsPage.palette'), t('SettingsPage.terminal'), t('SettingsPage.code'), t('SettingsPage.fontSize'), t('SettingsPage.font'), t('SettingsPage.lineHeight'), t('SettingsPage.prompt'), 'zsh', t('SettingsPage.chat'), t('SettingsPage.width'), t('SettingsPage.fullWidth'), t('FileSource.fold'), t('ModelBreakdown.turns'), t('SettingsPage.worked'), t('SettingsPage.chineseFont'), t('SettingsControls.resetToDefault_1523'), t('CjkFontPicker.default')],
    Icon: ContrastIcon,
    Body: AppearanceSettings,
    grouped: true
  },
  {
    id: 'shortcuts',
    group: t('SettingsPage.interface'),
    title: t('LineShell.shortcuts'),
    description: '',
    keywords: ['shortcut', 'keyboard', '快捷键'],
    Icon: BoltIcon,
    Body: ShortcutsSettings
  },
  {
    id: 'usage',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.usageQuota'),
    description: t('SettingsPage.agentSubscriptionQuotaInTheStatusBar'),
    keywords: [t('SettingsPage.statusBar'), t('SettingsPage.quota'), t('SettingsPage.percentage'), t('SettingsPage.used'), t('SettingsPage.remaining'), t('SettingsPage.reset'), t('SettingsPage.serviceWideReset'), t('SettingsPage.announcement'), 'limitreset', ...AGENT_KINDS],
    Icon: GaugeIcon,
    Body: UsageSettings,
    grouped: true
  },
  {
    id: 'notifications',
    group: t('SettingsPage.interface'),
    title: t('SettingsPage.notifications'),
    description: t('SettingsPage.howToNotifyYouWhenAgentsNeedYou'),
    keywords: [t('SettingsPage.notifications'), t('SettingsPage.alert'), t('SettingsPage.badge'), t('SettingsPage.foreground'), t('chatTools.wait'), t('SettingsPage.confirm'), t('SettingsPage.finished'), t('SettingsPage.unexpectedExit'), t('SettingsPage.approval'), t('approvalChoiceText.allow')],
    Icon: BellIcon,
    Body: NotificationSettings
  },
  {
    id: 'agents',
    group: 'Agent',
    title: t('SettingsPage.localAgents'),
    description: t('SettingsPage.installationSignInAndDefaultsForAgentExecution'),
    keywords: ['agent', '本机 Agent', 'Local Agents', '编程智能体', 'coding agents', t('ConversationList.agent'), t('SettingsPage.local'), t('InstalledAgentsSettings.installed'), t('AgentPicker.notInstalled'), t('SettingsPage.install'), t('SettingsPage.signIn'), t('SettingsPage.version'), t('SettingsPage.scan'), t('SettingsPage.environment'), t('SettingsPage.check'), 'path', t('SettingsPage.notFound'), t('RoutinesSection.enable'), t('SettingsPage.disable'), ...AGENT_KINDS],
    Icon: RobotIcon,
    Body: AgentSettings,
    grouped: true
  },
  {
    id: 'projects',
    group: t('ChatMentionMenu.project'),
    title: t('ChatMentionMenu.project'),
    description: t('SettingsPage.recentProjectsFilesCopiedIntoNewWorktreesSetup'),
    keywords: [t('ChatMentionMenu.project'), t('SettingsPage.repository'), t('ProjectPicker.recent'), t('SettingsPage.path'), t('SettingsPage.folder'), t('ProjectConfigDialog.projectConfiguration'), 'setup', 'check', 'worktree', t('CopyButton.copy'), '.env', t('SettingsPage.installDependencies'), t('SettingsPage.tests'), t('SettingsPage.review')],
    Icon: FolderIcon,
    Body: ProjectSettings
  },
  {
    id: 'support',
    group: t('ChatFontPicker.other'),
    title: t('SupportSettings.title'),
    description: t('SupportSettings.description'),
    keywords: [t('SupportSettings.share'), t('SupportSettings.copyShare'), t('SettingsPage.projectWebsite'), t('SupportSettings.feedback'), 'GitHub', 'share', 'feedback', 'support', 'issues'],
    Icon: ChatIcon,
    Body: SupportSettings
  },
  {
    id: 'about',
    group: t('ChatFontPicker.other'),
    title: t('SettingsPage.about'),
    description: t('SettingsPage.versionsConnectionAndGit'),
    keywords: ['about', '关于', t('SettingsPage.version'), t('SettingsPage.protocol'), t('SettingsPage.connection'), 'core', 'git', t('SettingsPage.environment')],
    Icon: InfoIcon,
    Body: AboutSettings
  }
]))

// How many agents run at once and keeping the computer awake; it follows 服务商.
const RUN_SECTION: Section = localized(() => ({
  id: 'run',
  group: 'Agent',
  title: t('ChatCodeRun.run'),
  description: t('SettingsPage.runDescription'),
  keywords: [t('SettingsPage.maximumConcurrentAgents'), t('SettingsPage.perAgentLimits'), t('SettingsPage.keepComputerAwake'), '并发', 'concurrency', 'awake', t('ChatPlan.execute'), t('GitInspector.task'), t('SettingsPage.planning'), ...AGENT_KINDS],
  Icon: PulseIcon,
  Body: RunSettings
}))

const PERMISSIONS_SECTION: Section = localized(() => ({
  id: 'permissions',
  group: 'Agent',
  title: t('SettingsPage.permissions'),
  description: t('SettingsPage.permissionsDescription'),
  keywords: [t('SettingsPage.permissions'), 'permission', t('SettingsPage.permissionGlobalDefault'), t('SettingsPage.permissionPerAgent'), t('SettingsPage.scheduledRunPermissions'), t('SettingsPage.unattended'), t('schedules.schedules'), t('SettingsPage.access'), 'chrome', t('SettingsPage.letClaudeCodeUseYourChrome'), t('SettingsPage.letAgentsReadYourConclaveRecords'), t('SettingsPage.records'), t('SettingsPage.history')],
  Icon: LockIcon,
  Body: PermissionSettings,
  grouped: true
}))

// How conversations behave: suggestions, to-dos, titles, archiving, the quick-task model.
const CONVERSATION_SECTION: Section = localized(() => ({
  id: 'conversation',
  group: t('sidebar.conversations'),
  title: t('sidebar.conversations'),
  description: t('SettingsPage.conversationDescription'),
  keywords: [t('SettingsPage.chat'), t('BrowserPanel.conversation'), t('SettingsPage.suggestNextStepsAfterEachTurn'), t('chatTools.toDos'), 'todo', t('ConversationList.title'), t('SettingsPage.naming'), t('ConversationActions.rename'), t('SettingsPage.firstTurn'), t('SettingsPage.everyTurn'), t('ConversationActions.archive'), t('SettingsPage.autoArchive'), t('SettingsPage.inactive'), t('SettingsPage.cleanup'), t('AgentModelPicker.model'), t('SettingsPage.quick'), t('ConversationBranches.commitMessage'), t('DiscussionView.summary'), 'haiku'],
  Icon: ChatIcon,
  Body: ConversationSettings
}))

// On a core that keeps them: the user's own slash commands; it follows 会话.
const CHAT_COMMANDS_SECTION: Section = localized(() => ({
  id: 'chat-commands',
  group: t('sidebar.conversations'),
  title: t('SettingsPage.chatCommands'),
  description: t('SettingsPage.savedPromptsAvailableWithInTheComposerEdit'),
  keywords: [t('chatTools.command'), t('SettingsPage.slash'), '/', t('ChatCommandSettings.prompt'), t('RoutinesSection.templates'), 'prompt', t('SettingsPage.chat'), t('BrowserPanel.conversation'), t('SettingsPage.shortcut')],
  Icon: TerminalIcon,
  Body: ChatCommandSettings,
  grouped: true
}))

const SCHEDULES_SECTION: Section = localized(() => ({
  id: 'schedules',
  group: t('sidebar.conversations'),
  title: t('SettingsPage.sectionSchedules'),
  description: t('SettingsPage.sectionSchedulesDesc'),
  keywords: [t('SettingsPage.sectionSchedules'), 'schedule', 'resume', 'quota', '定时', '预约', '续跑', '额度', '队列'],
  Icon: BellIcon,
  Body: SchedulesPanel,
  grouped: true
}))

const HISTORY_SECTION: Section = localized(() => ({
  id: 'history',
  group: t('SettingsPage.interface'),
  title: t('SettingsPage.sectionHistory'),
  description: t('SettingsPage.sectionHistoryDesc'),
  keywords: [t('SettingsPage.sectionHistory'), 'history', 'usage', 'token', 'stats', '统计', '用量', '历史'],
  Icon: GaugeIcon,
  Body: DashboardPanel,
  grouped: true
}))

// On a core with a skills library: the Agent Skills it installs for agents; it opens 扩展.
const SKILLS_SECTION: Section = localized(() => ({
  id: 'skills',
  group: t('SettingsPage.extensions'),
  title: t('SettingsPage.skills'),
  description: t('SettingsPage.installAgentSkillsSkillMdFromGitRepositories'),
  keywords: [t('SettingsPage.skills'), 'skill', 'skills', t('SettingsPage.plugins'), 'plugin', 'obsidian', 'markdown', t('SettingsPage.install'), t('SettingsPage.update'), t('SettingsPage.rollback'), t('SettingsPage.repository'), 'git', ...AGENT_KINDS],
  Icon: BoltIcon,
  Body: SkillsSettingsSection,
  grouped: true
}))

// On a core that keeps them: the user's MCP servers, handed to agents at each start; it follows 技能.
const MCP_SECTION: Section = localized(() => ({
  id: 'mcp',
  group: t('SettingsPage.extensions'),
  title: 'MCP',
  description: t('SettingsPage.manageMcpServersShareThemWithSelectedAgents'),
  keywords: ['mcp', t('SettingsPage.servers'), 'server', t('SettingsPage.tools'), 'tool', t('SettingsPage.import'), t('SettingsPage.connection'), t('SettingsPage.tests'), 'token', t('SettingsPage.token'), t('McpSettingsSection.environmentVariables'), t('McpSettingsSection.requestHeaders'), ...AGENT_KINDS],
  Icon: PlugIcon,
  Body: McpSettingsSection,
  grouped: true
}))

// On a core that keeps them: the agents' accounts and switching between them; it follows 外部智能体.
const ACCOUNTS_SECTION: Section = localized(() => ({
  id: 'accounts',
  group: 'Agent',
  title: t('AgentAccounts.title'),
  description: t('AgentAccounts.description'),
  keywords: [t('AgentAccounts.title'), 'account', 'login', t('AgentAccounts.signIn'), t('AgentAccounts.autoSwitch'), 'quota', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'claude', 'codex'],
  Icon: PersonIcon,
  Body: AgentAccountSettings,
  grouped: true
}))

const SESSION_IMPORT_SECTION: Section = localized(() => ({
  id: 'session-import',
  group: t('sidebar.conversations'),
  title: t('Nodes.sessionCleanup'),
  description: t('Nodes.sessionCleanupDescription'),
  keywords: [t('SettingsPage.sessionImport'), t('SettingsPage.import'), t('BrowserPanel.conversation'), t('SettingsPage.terminal'), 'import', 'session', 'resume', 'terminal', 'cli', ...AGENT_KINDS],
  Icon: DownloadIcon,
  Body: SessionImportSettings
}))

// On a core that keeps them: third-party coding plans agents can run on; it follows 账号.
const MODEL_PROVIDERS_SECTION: Section = localized(() => ({
  id: 'model-providers',
  group: 'Agent',
  title: t('SettingsPage.modelProviders'),
  description: t('SettingsPage.modelProvidersDescription'),
  keywords: [t('SettingsPage.modelProviders'), 'provider', 'api key', 'key', t('ModelProviderSettings.plan'), 'coding plan', '火山', 'volcengine', 'ark', 'glm', '智谱', 'z.ai', 'kimi', 'minimax', 'anthropic', 'openai', ...AGENT_KINDS],
  Icon: CloudIcon,
  Body: ModelProviderSettings,
  grouped: true
}))

// On a core that keeps a wire log: whether it does, and what it holds.
const DEBUG_SECTION: Section = localized(() => ({
  id: 'debug',
  group: t('ChatFontPicker.other'),
  title: t('SettingsPage.debug'),
  description: t('SettingsPage.rawDataExchangedBetweenConclaveAndAgents'),
  keywords: [t('SettingsPage.debug'), 'debug', t('Inspector.rawData'), t('SettingsPage.logs'), 'log', 'stdout', 'stderr', 'stdin', 'json', t('SettingsPage.protocol'), t('SettingsPage.traffic'), 'wire'],
  Icon: BugIcon,
  Body: DebugSettings
}))

const PLUGINS_SECTION: Section = localized(() => ({
  id: 'plugins',
  group: t('SettingsPage.integrations'),
  title: t('SettingsPage.plugins'),
  description: t('SettingsPage.taskSourcePluginsConfigureSignInAndFilters'),
  keywords: [t('SettingsPage.plugins'), t('SettingsPage.install'), t('SettingsPage.update'), t('PluginSettings.uninstall'), 'GitHub', 'Jira', 'Linear', '禅道', 'ZenTao', 'ZIP'],
  Icon: PuzzleIcon,
  Body: PluginSettings,
  grouped: true
}))

const PRIMARY_SECTIONS = new Set(['agents', 'accounts', 'model-providers', 'mcp', 'skills', 'plugins', 'appearance', 'shortcuts', 'usage', 'debug'])

function settingsCategory(id: string): string {
  return PRIMARY_SECTIONS.has(id) ? id : id === 'history' ? 'usage' : 'shortcuts'
}

function matches(section: Section, needle: string): boolean {
  return [section.title, section.description, ...section.keywords].some((text) => messageSearchText(text).toLowerCase().includes(needle))
}

export function SettingsPage() {
  const locale = useLocale((state) => state.locale)
  const content = useRef<HTMLDivElement>(null)
  const plugins = useCore((s) => s.rpc?.features.includes('plugins') ?? false)
  const skills = useSkillsSupported()
  const mcp = useMcpServersSupported()
  const sessionImport = useSessionImportSupported()
  const modelProviders = useModelProvidersSupported()
  const accounts = useAccountsSupported()
  const chatCommands = useChatCommandsSupported()
  const wireLog = useWireLogSupported()
  const run = useRunSettingsShown()
  const sections = useMemo(() => {
    const information = SECTIONS.filter((section) => section.id === 'support' || section.id === 'about')
    const own = SECTIONS.filter((section) => section.id !== 'about' && section.id !== 'support' && (section.id !== 'notifications' || canNotify()))
      .flatMap((section) => {
        if (section.id === 'usage') return [section, HISTORY_SECTION]
        if (section.id === 'agents') {
          return [
            section, ...(accounts ? [ACCOUNTS_SECTION] : []), ...(modelProviders ? [MODEL_PROVIDERS_SECTION] : []), ...(run ? [RUN_SECTION] : []), PERMISSIONS_SECTION,
            CONVERSATION_SECTION, SCHEDULES_SECTION, ...(chatCommands ? [CHAT_COMMANDS_SECTION] : []), ...(sessionImport ? [SESSION_IMPORT_SECTION] : []),
            ...(skills ? [SKILLS_SECTION] : []), ...(mcp ? [MCP_SECTION] : [])
          ]
        }
        return [section]
      })
    return [...own, ...(plugins ? [PLUGINS_SECTION] : []), ...(wireLog ? [DEBUG_SECTION] : []), ...information]
  }, [skills, mcp, sessionImport, accounts, modelProviders, chatCommands, wireLog, plugins, run, locale])
  const requested = useCore(s => s.settingsSection)
  const activeId = requested ?? 'appearance'
  const [query, setQuery] = useState('')
  useEffect(() => { setQuery('') }, [activeId])
  const needle = query.trim().toLowerCase()
  const visible = needle ? sections.filter((section) => matches(section, needle)) : sections
  // While searching, stay on the chosen section if it still matches, else show the first match.
  const active = visible.find((section) => section.id === activeId) ?? visible[0]
  const category = active && settingsCategory(active.id)
  const navigation = needle ? visible : sections.filter(section => PRIMARY_SECTIONS.has(section.id))
  const categories = [...new Set(navigation.map(section => section.group))]
  const related = needle ? [] : sections.filter(section => settingsCategory(section.id) === category)
  const choose = (id: string) => { useCore.setState({ settingsSection: id }); setQuery('') }
  useEffect(() => { content.current?.scrollTo({ top: 0 }) }, [active?.id])

  return (
    <div className="settings" data-testid="global-settings">
      <aside className="settings-nav" aria-label={t('SettingsPage.settingsCategories')}>
        <div className="settings-nav-top">
          <button type="button" className="settings-back icon-button" aria-label={t('SettingsPage.back', { value1: '' })} onClick={() => setSettingsOpen(false)}><ArrowLeftIcon /></button>
          <h1>{t('LineShell.settings')}</h1>
        </div>
        <div className="settings-search">
          <SearchIcon />
          <input
            className="input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('SettingsPage.searchSettings')}
            aria-label={t('SettingsPage.searchSettings')}
          />
        </div>
        <nav className="settings-groups">
          {categories.map((group) => (
            <div key={group} className="settings-group">
              <p className="settings-group-title">{group}</p>
              {navigation
                .filter((section) => section.group === group)
                .map((section) => (
                  <button
                    key={section.id}
                    data-testid={`settings-${section.id}`}
                    type="button"
                    className="settings-nav-item"
                    aria-current={section.id === (needle ? active?.id : category) ? 'page' : undefined}
                    onClick={() => choose(section.id)}
                  >
                    <section.Icon />
                    {section.title}
                  </button>
                ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="settings-content" ref={content}>
        <div className="settings-inner" data-section={active?.id}>
          {related.length > 1 && <nav className="settings-related" aria-label={t('SettingsPage.settingsCategories')}>
            {related.map(section => <button key={section.id} type="button" className="button ghost"
              data-testid={`settings-option-${section.id}`} aria-current={section.id === active?.id ? 'page' : undefined}
              onClick={() => choose(section.id)}>{section.id === 'shortcuts' ? t('LineShell.shortcutKeys') : section.title}</button>)}
          </nav>}
          {active ? (
            <section aria-labelledby={`settings-${active.id}`}>
              <header className="settings-section-header">
                <h2 id={`settings-${active.id}`}>{active.title}</h2>
                {active.description ? <p>{active.description}</p> : null}
              </header>
              {active.grouped ? <active.Body /> : (
                <div className="settings-card">
                  <active.Body />
                </div>
              )}
            </section>
          ) : (
            <div className="settings-none" role="status"><SearchIcon /><p>{tr('SettingsPage.noSettingsFoundFor', { value1: query.trim() })}</p><button type="button" className="button" onClick={() => setQuery('')}>{t('SettingsPage.clearSearch')}</button></div>
          )}
        </div>
      </div>
    </div>
  )
}
