import { UsageSettings } from './UsageSettings'
import { localized, messageSearchText, t, tr, useLocale } from '../i18n'
import type { WireUsage } from '@conclave/protocol'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { AGENT_KINDS, agentDescriptor, agentModeText, PROTOCOL_VERSION, quickModel, UNATTENDED_MODES, type AgentKind } from '@conclave/protocol'
import packageJson from '../../package.json'
import { perform, setAwakeMode, setChatSettings, setSettingsOpen, useAwakeSupported, useCore, useActiveSpace, useChatOptionsSupported, useChatCommandsSupported, useMcpServersSupported, useModelProvidersSupported, useAccountsSupported, useSkillsSupported, useWireLogSupported } from '../core-store'
import { setPreference, usePreferences } from '../preferences'
import { UNATTENDED_LABEL } from '../schedules'
import { detectedAgents, useInstalledAgents } from '../installed-agents'
import { useAgentCatalog } from '../agent-models'
import { ChatPicker } from './ChatPicker'
import { PluginSettings } from './PluginSettings'
import { InstalledAgentsSettings } from './InstalledAgentsSettings'
import { agentLabel } from '../labels'
import { appVersion, canNotify, notificationPermission, requestNotificationPermission } from '../desktop-bridge'
import { formatBytes } from '../wire-entries'
import {
  AgentIcon,
  ArrowLeftIcon,
  BellIcon,
  BugIcon,
  ChatIcon,
  ContrastIcon,
  GaugeIcon,
  GlobeIcon,
  InfoIcon,
  PlugIcon,
  CloudIcon,
  PersonIcon,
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
import { ModelProviderSettings } from './ModelProviderSettings'
import { AgentAccountSettings } from './AgentAccountSettings'
import { Segmented, SettingsGroup, SettingsRow, Stepper, Toggle } from './SettingsControls'
import { AboutLinks } from './SupportSettings'
import { SECTION_CATEGORY } from '../assembly-navigation'
import { awakeProblem } from '../awake-status'
import { providerFor } from '../model-provider-choice'
import { resolveStartMode, startModes } from '../start-permissions'
import { AppearanceSettings } from './AppearanceSettings'
import { SchedulesPanel } from './SchedulesPanel'
import { DashboardPanel } from './DashboardPanel'
import './settings-page.css'

function NotificationSettings() {
  const notifications = usePreferences((s) => s.notifications)
  const [permission, setPermission] = useState(notificationPermission)
  useEffect(() => {
    const refresh = () => setPermission(notificationPermission())
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const status = permission === 'denied' ? 'SettingsPage.notificationsBlocked'
    : notifications && permission === 'default' ? 'SettingsPage.notificationsNeedPermission' : null
  return (
    <SettingsRow
      label={t('SettingsPage.systemNotifications')}
      description={<>{t('SettingsPage.whenTheWindowIsInTheBackgroundNotify')}{status && <span className="settings-row-status" role="status">{t(status)}</span>}</>}
      control={(labelId) => <Toggle labelId={labelId} checked={notifications} onChange={(next) => {
        setPreference('notifications', next)
        if (next) void requestNotificationPermission().then(setPermission)
        else setPermission(notificationPermission())
      }} />}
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
  const problem = awakeProblem(awake)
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
          description={<>{t('SettingsPage.agentsWaitingForYourInputDoNotPrevent')}
            {problem && <span className="settings-row-status" role="status">{problem}</span>}
          </>}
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

function AgentPermissionRow({ agent, globalDefault, override, onChange }: {
  agent: AgentKind; globalDefault: string; override?: string; onChange: (mode: string) => void
}) {
  const locale = useLocale((s) => s.locale)
  const { space } = useActiveSpace()
  const providers = useCore((s) => s.modelProviders)
  const provider = providerFor(providers, space.modelProvider, agent)
  const optionsSupported = useChatOptionsSupported()
  const catalog = useAgentCatalog(agent, optionsSupported, provider)
  const offered = startModes(agent, catalog?.models.find((model) => model.isDefault))
  const inheritedMode = resolveStartMode(agent, offered, globalDefault)
  const effectiveMode = resolveStartMode(agent, offered, globalDefault, override)
  const effectiveText = agentModeText(agent, effectiveMode, locale)
  const label = agentLabel(agent)
  // Keep Auto configurable for drafts that select a model offering it.
  const supportedModes = [...new Set([...offered, ...(agentDescriptor(agent).capabilities.autoMode ? ['auto'] : [])])]
  return (
    <div className="permissions-agent-row" data-override={Boolean(override) || undefined}>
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
          onChange={onChange}
        />
      </div>
    </div>
  )
}

function PermissionSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const globalDefault = usePreferences((s) => s.globalDefaultPermission)
  const agentDefaults = usePreferences((s) => s.agentDefaultPermissions)
  const installed = useInstalledAgents()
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
          {installed.map((agent) => <AgentPermissionRow key={agent} agent={agent} globalDefault={globalDefault}
            override={agentDefaults[agent]} onChange={(next) => changeAgentMode(agent, next)} />)}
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

function AboutSettings() {
  // What runs, not what the renderer was built from: a beta build sets its own version.
  const [version, setVersion] = useState(packageJson.version)
  useEffect(() => {
    void appVersion().then((running) => { if (running) setVersion(running) })
  }, [])
  return (
    <>
      <SettingsRow label={t(window.conclave ? 'SettingsPage.desktopVersion' : 'SettingsPage.appVersion')} control={() => <span className="mono">{version}</span>} />
      <SettingsRow label={t('SettingsPage.protocolVersion')} control={() => <span className="mono">{PROTOCOL_VERSION}</span>} />
      <AboutLinks />
    </>
  )
}

type Section = {
  id: keyof typeof SECTION_CATEGORY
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
    ['SettingsPage.newLineShortcut', `${PRIMARY_KEY_LABEL}N`], ['Shell.command', `${PRIMARY_KEY_LABEL}K`],
    ['SettingsPage.quickOpenShortcut', `${PRIMARY_KEY_LABEL}P`], ['SettingsPage.liveGridShortcut', `${PRIMARY_KEY_LABEL}\\`],
    ['SettingsPage.switchTabShortcut', `${PRIMARY_KEY_LABEL}1–9`], ['SettingsPage.sidebarShortcut', `${PRIMARY_KEY_LABEL}B`],
    ['SettingsPage.filesShortcut', `${PRIMARY_KEY_LABEL}${PRIMARY_KEY_LABEL === '⌘' ? '⇧' : 'Shift+'}E`],
    ['SettingsPage.terminalShortcut', 'Ctrl+`'], ['LineShell.settings', `${PRIMARY_KEY_LABEL},`], ['SettingsPage.closeSettingsShortcut', 'Esc']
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
    title: t('LineShell.shortcutKeys'),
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
    id: 'about',
    group: t('ChatFontPicker.other'),
    title: t('SettingsPage.about'),
    description: t('SettingsPage.aboutDescription'),
    keywords: ['about', '关于', t('SettingsPage.version'), t('SettingsPage.protocol'), t('SupportSettings.title'), t('SupportSettings.share'), 'GitHub', 'feedback', 'support', 'issues'],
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
  keywords: [t('SettingsPage.maximumConcurrentAgents'), t('SettingsPage.perAgentLimits'), t('SettingsPage.keepComputerAwake'), '并发', 'concurrency', 'awake', t('SettingsPage.sectionSchedules'), ...AGENT_KINDS],
  Icon: PulseIcon,
  Body: RunSettings
}))

const PERMISSIONS_SECTION: Section = localized(() => ({
  id: 'permissions',
  group: 'Agent',
  title: t('SettingsPage.permissions'),
  description: t('SettingsPage.permissionsDescription'),
  keywords: [t('SettingsPage.permissions'), 'permission', t('SettingsPage.permissionGlobalDefault'), t('SettingsPage.permissionPerAgent'), t('SettingsPage.scheduledRunPermissions'), t('SettingsPage.unattended'), t('schedules.schedules'), t('SettingsPage.access'), t('SettingsPage.letAgentsReadYourConclaveRecords'), t('SettingsPage.records'), t('SettingsPage.history')],
  Icon: LockIcon,
  Body: PermissionSettings,
  grouped: true
}))

const CONVERSATION_SECTION: Section = localized(() => ({
  id: 'conversation',
  group: 'Agent',
  title: t('sidebar.conversations'),
  description: t('SettingsPage.conversationDescription'),
  keywords: [t('SettingsPage.chat'), t('SettingsPage.suggestNextStepsAfterEachTurn'), t('SettingsPage.modelForQuickTasks_1609'), t('ConversationBranches.commitMessage'), 'haiku'],
  Icon: ChatIcon,
  Body: ConversationSettings
}))

// On a core that keeps them: the user's own slash commands; it follows 会话.
const CHAT_COMMANDS_SECTION: Section = localized(() => ({
  id: 'chat-commands',
  group: 'Agent',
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

function matches(section: Section, needle: string): boolean {
  return [section.title, section.description, ...section.keywords].some((text) => messageSearchText(text).toLowerCase().includes(needle))
}

export function SettingsPage() {
  const locale = useLocale((state) => state.locale)
  const content = useRef<HTMLDivElement>(null)
  const plugins = useCore((s) => s.rpc?.features.includes('plugins') ?? false)
  const skills = useSkillsSupported()
  const mcp = useMcpServersSupported()
  const schedules = useCore((s) => s.rpc?.features.includes('schedules') ?? false)
  const modelProviders = useModelProvidersSupported()
  const accounts = useAccountsSupported()
  const chatCommands = useChatCommandsSupported()
  const wireLog = useWireLogSupported()
  const run = useRunSettingsShown()
  const sections = useMemo(() => SECTIONS.flatMap((section): Section[] => {
    if (section.id === 'notifications' && !canNotify()) return []
    if (section.id === 'usage') return [section, HISTORY_SECTION]
    if (section.id === 'agents') return [
      section, ...(run ? [RUN_SECTION] : []), PERMISSIONS_SECTION, CONVERSATION_SECTION,
      ...(chatCommands ? [CHAT_COMMANDS_SECTION] : []), ...(accounts ? [ACCOUNTS_SECTION] : []),
      ...(modelProviders ? [MODEL_PROVIDERS_SECTION] : []), ...(skills ? [SKILLS_SECTION] : []), ...(mcp ? [MCP_SECTION] : []),
      ...(plugins ? [PLUGINS_SECTION] : [])
    ]
    return [section]
  }).concat(schedules ? [SCHEDULES_SECTION] : [], wireLog ? [DEBUG_SECTION] : []), [skills, mcp, schedules, accounts, modelProviders, chatCommands, wireLog, plugins, run, locale])
  const requested = useCore(s => s.settingsSection)
  const activeId = requested === 'support' ? 'about' : requested ?? 'appearance'
  useEffect(() => {
    if (requested === 'session-import') setSettingsOpen(true, requested)
  }, [requested])
  const [query, setQuery] = useState('')
  useEffect(() => { setQuery('') }, [activeId])
  const needle = query.trim().toLowerCase()
  const visible = needle ? sections.filter((section) => matches(section, needle)) : sections
  // While searching, stay on the chosen section if it still matches, else show the first match.
  const active = visible.find((section) => section.id === activeId) ?? (needle ? visible[0] : sections.find((section) => section.id === 'appearance'))
  const category = active && SECTION_CATEGORY[active.id]
  const navigation = needle ? visible : sections.filter(section => PRIMARY_SECTIONS.has(section.id))
  const categories = [...new Set(navigation.map(section => section.group))]
  const related = needle ? [] : sections.filter(section => SECTION_CATEGORY[section.id] === category)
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
                    {!needle && section.id === 'shortcuts' ? t('LineShell.shortcuts') : section.title}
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
              onClick={() => choose(section.id)}>{section.title}</button>)}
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
