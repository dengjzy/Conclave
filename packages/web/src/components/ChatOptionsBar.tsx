import type { ReactNode } from 'react'
import { getLocale, localized, t } from '../i18n'
import { agentDescriptor, agentModeText, ChatPermissionMode, helperAllowsMode, isHelper, type AgentKind, type ChatContextUse, type ChatItem, type ChatModel, type ChatOption, type Conversation } from '@conclave/protocol'
import { perform } from '../core-store'
import { defaultStartMode, displayedPermissionMode, startModes, wirePermissionMode, type LegacyPermissionModes } from '../start-permissions'
import { useAgentCatalog } from '../agent-models'
import { ChatModelPicker, ChatPicker, type PickerOption } from './ChatPicker'

type StateItem = Extract<ChatItem, { kind: 'state' }>

export function modeLabel(agent: AgentKind, mode: string): string {
  return agentModeText(agent, mode, getLocale())?.label ?? mode
}

// The modes as the picker lists them; one the agent offers but cannot be picked now stays greyed.
export function modeOptions(agent: AgentKind, modes: readonly string[], offered: readonly string[] = modes): PickerOption[] {
  return modes.map((mode) => ({
    value: mode,
    label: modeLabel(agent, mode),
    description: agentModeText(agent, mode, getLocale())?.description ?? null,
    disabled: !offered.includes(mode)
  }))
}

// Only the modes worth a second look stand out: planning, and running with nothing asked.
export function modeTone(mode: string | null): string | undefined {
  return mode === 'plan' || mode === 'bypass' ? mode : undefined
}

const EFFORT_LABEL: Record<string, string> = localized(() => ({
  none: t('ChatOptionsBar.none'),
  minimal: t('ChatOptionsBar.minimal'),
  low: t('ChatOptionsBar.low'),
  medium: t('ChatOptionsBar.medium'),
  high: t('ChatOptionsBar.high'),
  xhigh: t('ChatOptionsBar.extraHigh'),
  max: t('ChatOptionsBar.maximum'),
  ultra: t('ChatOptionsBar.ultra')
}))

export function effortLabel(effort: string): string {
  return EFFORT_LABEL[effort] ?? effort
}

function tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  return count >= 1000 ? `${Math.round(count / 1000)}k` : String(count)
}

// How full the context window is; before the window is known, only the tokens.
function ContextRing({ context }: { context: ChatContextUse }) {
  const ratio = context.window ? Math.min(1, context.used / context.window) : null
  const title = ratio === null
    ? t('ChatOptionsBar.contextTokens', { value1: tokens(context.used) })
    : t('ChatOptionsBar.context', { value1: Math.round(ratio * 100), value2: tokens(context.used), value3: tokens(context.window ?? 0) })
  const radius = 7
  const length = 2 * Math.PI * radius
  const level = ratio === null ? 'normal' : ratio >= 0.85 ? 'critical' : ratio >= 0.6 ? 'warning' : 'normal'
  return (
    <span className="chat-context" role="img" aria-label={title} data-tooltip={title} data-tooltip-side="top-end" data-level={level}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r={radius} className="chat-context-track" />
        {ratio !== null && (
          <circle cx="10" cy="10" r={radius} className="chat-context-fill" strokeDasharray={`${ratio * length} ${length}`} transform="rotate(-90 10 10)" />
        )}
      </svg>
      {ratio !== null && <span>{Math.round(ratio * 100)}%</span>}
    </span>
  )
}

// A choice the stage reports but does not list (a mode Conclave has no name for) still shows.
function withCurrent(values: readonly string[], current: string | null): string[] {
  return current && !values.includes(current) ? [current, ...values] : [...values]
}

export function ComposerActions({ children }: { children: ReactNode }) {
  return <>
    <span className="chat-dock-spacer" />
    <div className="chat-dock-actions">{children}</div>
  </>
}

// Idle Lines use the next start's choices until the next stage reports its configuration.
export function ChatOptionsBar({ conversation, state, compact = false, children, legacyModes }: { conversation: Conversation; state: StateItem | null; compact?: boolean; children: ReactNode; legacyModes?: LegacyPermissionModes }) {
  const { id, agent, chatOptions: next } = conversation
  const managed = Boolean(conversation.squadRunId || conversation.parentConversationId || conversation.workspaceReadOnly)
  const running = conversation.sessionId !== null
  const catalog = useAgentCatalog(agent, !conversation.nodeOffline, conversation.nodeId)

  // Verify if state belongs to this agent
  const stateMatchesAgent = Boolean(
    state && (
      running
        ? true
        : (catalog?.models?.some((cm) => state.models.some((sm) => sm.id === cm.id)) ?? true)
    )
  )
  const activeState = stateMatchesAgent ? state : null

  // An older core takes options only from a running agent.
  if (!running && !next && !catalog) return <ComposerActions>{children}</ComposerActions>
  const idle = !conversation.nodeOffline && (!running || conversation.chat?.turn === 'idle')
  const set = (option: ChatOption, value: string) => {
    const parsed = option === 'permissionMode' ? ChatPermissionMode.safeParse(value) : null
    const wire = parsed?.success ? wirePermissionMode(parsed.data, legacyModes) : null
    void perform(rpc => rpc.call('conversations.setOption', { id, option, value: wire?.permissionMode ?? value, ...(wire?.clientBypass === false ? { clientBypass: false } : {}) }))
  }

  // Prefer live stage state while running; otherwise prefer fresh catalog over prior stage state.
  const availableModels = (running && activeState && activeState.models.length > 0)
    ? activeState.models
    : (catalog?.models && catalog.models.length > 0 ? catalog.models : (activeState?.models ?? []))

  let modelId = (running && activeState) ? activeState.model : (next?.model ?? activeState?.model)
  if (!availableModels.some((m) => m.id === modelId)) {
    modelId = availableModels.find((m) => m.isDefault)?.id ?? availableModels[0]?.id ?? null
  }

  const currentModel = availableModels.find((each) => each.id === modelId)
  let effort = (running && activeState) ? activeState.effort : (next?.effort ?? (next?.model && next.model !== activeState?.model ? null : activeState?.effort))
  if (effort && currentModel && !currentModel.efforts.includes(effort)) {
    effort = currentModel.efforts[0] ?? null
  }

  const descriptor = agentDescriptor(agent)
  const offered = (running && activeState
    ? [...new Set(activeState.permissionModes.map(mode => displayedPermissionMode(mode, legacyModes)))]
    : conversation.planOnly
      ? ['plan' as const]
      : startModes(agent, currentModel, legacyModes)
  ).filter((mode) => !isHelper(conversation) || helperAllowsMode(mode))

  const permissionMode = (running && activeState)
    ? displayedPermissionMode(activeState.permissionMode, legacyModes)
    : (displayedPermissionMode(next?.permissionMode ?? activeState?.permissionMode, legacyModes) ?? defaultStartMode(agent, offered))

  const modes = withCurrent(offered, permissionMode)
  const models = availableModels
  const presets = descriptor.agentPresets
  const currentPreset = next?.agentPreset ?? presets?.defaultPreset ?? null
  const later = running ? null : t('ChatOptionsBar.appliesWhenYouSendTheNextMessage')
  return (
    <>
      {models.length > 0 && (
        <ChatModelPicker
          align="start"
          models={models.map((each) => ({ value: each.id, label: each.label, description: each.description, efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })) }))}
          model={modelId ?? null}
          effort={effort ?? null}
          disabled={managed || !idle}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : later ?? (idle ? undefined : t('ChatOptionsBar.changeModelAndReasoningEffortAfterThisTurn'))}
          onModel={(value) => set('model', value)}
          onEffort={(value) => set('effort', value)}
        />
      )}
      {models.length > 0 && (modes.length > 0 || presets) && <span className="chat-dock-sep" aria-hidden="true" />}
      {modes.length > 0 && (
        <ChatPicker
          label={t('ChatHandoff.permissionMode')}
          value={permissionMode}
          placeholder={t('ChatHandoff.permissionMode')}
          options={modeOptions(agent, modes, offered).map((option) => conversation.workspaceReadOnly ? { ...option, label: conversation.squadRunId || conversation.profile ? t('ChatOptionsBar.readOnly') : t('ChatOptionsBar.readOnlyCoordination') } : option)}
          tone={modeTone(permissionMode)}
          disabled={managed || Boolean(conversation.nodeOffline) || (!descriptor.capabilities.optionsWhileBusy && !idle)}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : later ?? undefined}
          onChange={(mode) => set('permissionMode', mode)}
        />
      )}
      {presets && (
        <ChatPicker
          label={t('ChatOptionsBar.agentPreset')}
          value={currentPreset}
          placeholder={t('ChatOptionsBar.agentPreset')}
          options={presets.options.map((opt) => ({ value: opt.id, label: opt.label, description: opt.description ?? null }))}
          disabled={managed || Boolean(conversation.nodeOffline) || (!descriptor.capabilities.optionsWhileBusy && !idle)}
          title={managed ? t(conversation.profile ? 'AgentProfiles.fixedConfig' : 'ChatOptionsBar.useThisSquadSConfiguration') : later ?? undefined}
          onChange={(preset) => set('agentPreset', preset)}
        />
      )}
      <ComposerActions>
        {!compact && activeState?.context && running && <ContextRing context={activeState.context} />}
        {children}
      </ComposerActions>
    </>
  )
}
