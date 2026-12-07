import { RoomTranscript, useRoomMention } from './WorkspacePeerRoom'
import { getLocale, t, tr } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import { AGENT_KINDS, agentDescriptor, ChatPermissionMode, type ExternalSession, type AgentKind, type ChatCatalog } from '@conclave/protocol'
import { closeConversationDraft, completeConversationDraft, perform, showProjectSessions, useActiveSpace, useChatImagesSupported, useChatOptionsSupported, useConversationWorktreesSupported, useCore, useRemoteWorkspaceSupported, useScheduleImagesSupported, useSchedulesSupported, useSessionImportSupported, useStartBranchSupported } from '../core-store'
import { resumeSession, useExternalSessionsWhen } from '../external-sessions'
import { OtherProjectsHint } from './OtherProjectsHint'
import { ConversationTip } from './ConversationTip'
import { defaultAgent } from '../default-agent'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { conclaveEntries, type CommandEntry } from '../chat-commands'
import { AgentQuotaHint, confirmQuota, modelText, RecommendedMark, useRecommendation } from './AgentQuota'
import { usePreferences } from '../preferences'
import { useChatTypeface } from '../chat-typeface'
import { openWithFirstMessage, startOptions } from './ConversationActions'
import { sendsMessage } from './ChatComposer'
import { ChatAddMenu, ChatImageStrip, useComposerImages } from './ChatImages'
import { ScheduleSendButton } from './ScheduleSendButton'
import { createSchedule } from '../schedules'
import { useChatCommandMenu } from './ChatCommandMenu'
import { useChatMentionMenu } from './ChatMentionMenu'
import { MentionField, useMentionedText } from './ChatMentionField'
import { messageReferences, writeMentionedText } from '../chat-mentions'
import { defaultStartMode, effortLabel, modeOptions, modeTone, startModes } from './ChatOptionsBar'
import { ChatModelPicker, ChatPicker } from './ChatPicker'
import { AgentIcon, CloseIcon, EnterIcon, FolderIcon } from './icons'
import { ProjectPicker } from './ProjectPicker'
import { FolderBrowserModal } from './FolderBrowserModal'
import { DraftBranchPicker, useProjectBranches } from './DraftBranchPicker'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { agentCatalogScope } from '../agent-models'
import { catalogKey, providerFor } from '../model-provider-choice'
import { ProviderPicker } from './ProviderPicker'
import { localNodeLabel, useCoreNodes, useNodeInspection, useNodeProviders } from '../workspace-nodes'
import { MatterDraftContext, withMatterSnapshot } from './MatterDraftContext'

function ResumableDraftHint({ sessions, projectPaths, nodeId }: { sessions: readonly ExternalSession[] | null; projectPaths: readonly string[]; nodeId?: string }) {
  if (!sessions) return null
  const matched = sessions.filter((s) => s.status === 'new' && s.problem === null && (projectPaths.length === 0 || projectPaths.some((p) => p === s.cwd || s.cwd.startsWith(p + '/') || p.startsWith(s.cwd + '/'))))
  const target = matched[0] ?? (projectPaths.length === 0 ? sessions.find((s) => s.status === 'new' && s.problem === null) : null)
  if (!target) return null
  return (
    <div className="conversation-draft-resumable-hint">
      <span className="muted">{t('ResumableSessions.title')}：</span>
      <button type="button" className="link-button" onClick={() => void resumeSession(target, nodeId)}>
        {target.title || target.sessionId}（{agentLabel(target.agent)}）
      </button>
      <button type="button" className="link-button muted" onClick={() => showProjectSessions(nodeId)}>
        {t('ResumableSessions.viewAll')}
      </button>
    </div>
  )
}

// A new conversation while chats are the default: the agent and projects are picked on the page,
// and the first message creates the conversation and starts the agent, so none is left empty.
// Opened on an inbox issue, it looks into that issue: the agent reads it first, in a mode that only
// reads and plans unless another is picked, and the message is what the user adds, if anything.
export function ConversationDraft() {
  const localAgents = useInstalledAgents()
  const from = useCore((s) => s.conversationDraftFrom)
  const target = useCore(s => s.conversationDraftTarget)
  const assembly = useCore(s => s.conversationDraftMatter)
  const label = useCore(s => s.conversationDraftLabel)
  const matter = useCore(s => assembly ? s.matters.find(row => row.id === assembly.id) : undefined)
  const focusedDraft = Boolean(assembly || label)
  const { space } = useActiveSpace()
  const nodes = useCoreNodes(false).filter(node => node.supportsAgentHost)
  const [nodeId, setNodeId] = useState(target?.nodeId ?? 'local')
  const remote = nodeId === 'local' ? undefined : nodeId
  const node = nodes.find(entry => entry.id === nodeId)
  const { inspection } = useNodeInspection(remote)
  const remoteEnvironment = inspection?.core?.environment
  const installed = remote && remoteEnvironment ? AGENT_KINDS.filter(kind => remoteEnvironment.checks.some(check => check.tool === kind && check.status !== 'missing')) : remote ? AGENT_KINDS : localAgents
  const recommendation = useRecommendation(localAgents)
  const initial = from?.configuration
  const composerId = useCore(s => s.conversationDraftKey)
  const defaultAgentKind = initial?.agent ?? space.defaultAgent ?? defaultAgent(Object.values(useCore.getState().conversations).filter(item => (item.spaceId ?? 'default') === space.id))
  const [pickedAgent, setAgent] = useState<AgentKind | null>(() => target?.agent ?? defaultAgentKind ?? null)
  const agent = (remote || focusedDraft) && (!pickedAgent || !installed.includes(pickedAgent)) ? installed[0] ?? null : pickedAgent
  // Asked for again while the page is open (another project's ＋), it takes the new ones.
  const requested = useCore((s) => s.conversationDraftProjects)
  const [localPaths, setProjectPaths] = useState<string[]>(() => [...((!target || target.nodeId === 'local' ? requested?.paths : undefined) ?? space.projectPaths)])
  const [remoteDirectory, setRemoteDirectory] = useState(() => target ? requested?.paths[0] ?? '' : '')
  const [browsing, setBrowsing] = useState(false)
  useEffect(() => { if (requested && !target) setProjectPaths([...requested.paths]) }, [requested, target])
  const projectPaths = remote ? (remoteDirectory.trim() ? [remoteDirectory.trim()] : []) : localPaths
  const [worktree, setWorktree] = useState(false)
  const [draft] = useState(() => composerDraft(composerId))
  const { value, setText, setValue } = useMentionedText({ text: draft.text, mentions: draft.mentions })
  const { text } = value
  const [busy, setBusy] = useState(false)
  // Kept per agent, so switching back finds the mode picked for it.
  const [modes, setModes] = useState<Partial<Record<AgentKind, ChatPermissionMode>>>(() => {
    const mode = ChatPermissionMode.safeParse(initial?.permissionMode)
    return initial && mode.success ? { [initial.agent]: mode.data } : {}
  })
  const [presets, setPresets] = useState<Partial<Record<AgentKind, string>>>(() => {
    return initial?.agentPreset ? { [initial.agent]: initial.agentPreset } : {}
  })
  // A model or effort left unpicked is the agent's own default, which the start does not pass.
  const [picks, setPicks] = useState<Partial<Record<AgentKind, { model?: string; effort?: string }>>>(() => initial ? {
    [initial.agent]: { model: initial.model ?? undefined, effort: initial.effort ?? undefined }
  } : {})
  // The model provider picked, for whichever agent it serves; null is the agent's own account.
  const [providerId, setProviderId] = useState<string | null>(() => target?.provider ?? initial?.modelProvider ?? (remote ? null : space.modelProvider ?? null))
  const { providers } = useNodeProviders(remote)
  const accounts = useCore((s) => s.accounts)
  const environment = useCore((s) => s.environment)
  const providerOf = (kind: AgentKind | null) => providerFor(providers, providerId, kind)
  const keyFor = (kind: AgentKind) => {
    const chosenProvider = providerOf(kind)
    return `${nodeId}:${catalogKey(kind, chosenProvider, chosenProvider ? null : agentCatalogScope(kind, remote ? null : accounts, remote ? remoteEnvironment ?? null : environment))}`
  }
  // Each agent's models (a provider's where it runs on one), asked for once it is picked; absent
  // while asking, null when core cannot say.
  const [catalogs, setCatalogs] = useState<Record<string, ChatCatalog | null>>({})
  const rpc = useCore((s) => s.rpc)
  const deferStart = rpc?.features.includes('deferred-conversation-start') ?? false
  const optionsSupported = useChatOptionsSupported()
  const remoteWorkspaceSupported = useRemoteWorkspaceSupported()
  const imagesSupported = useChatImagesSupported(remote)
  const sessionImportSupported = useSessionImportSupported()
  const externalSessions = useExternalSessionsWhen(sessionImportSupported && (!remote || node?.status === 'online'), remote)
  const worktreesSupported = useConversationWorktreesSupported()
  const inWorktree = !remote && worktree && worktreesSupported && projectPaths.length > 0
  // The primary project's branch: where its worktree starts, or what it is switched to; null keeps
  // the one checked out. Picked again for each primary.
  const startBranchSupported = useStartBranchSupported(remote)
  const primary = startBranchSupported ? (projectPaths[0] ?? null) : null
  const workspaceScope = remote ? { nodeId: remote, spaceId: space.id } : {}
  const branches = useProjectBranches(primary, workspaceScope)
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => setBranch(null), [primary, remote, space.id])
  const startBranch = branches.options?.git ? branch : null
  const attached = useComposerImages(draft.images)
  useEffect(() => saveComposerDraft(composerId, { ...value, images: attached.images }), [composerId, value, attached.images])
  const width = usePreferences((s) => s.chatWidth)
  const typeface = useChatTypeface()
  const schedulesSupported = useSchedulesSupported()
  const scheduleImagesSupported = useScheduleImagesSupported()
  const canSchedule = !remote && agent !== null && schedulesSupported && Boolean(agentDescriptor(agent).capabilities.unattended)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  // Only the user's own commands: the agent has not started to say what it takes.
  const chatCommands = useCore((s) => s.chatCommands)
  const scheduleCommand = useMemo((): CommandEntry | null => canSchedule ? ({
    source: 'conclave',
    name: 'schedule',
    description: t('ChatComposer.scheduleMessage'),
    argumentHint: null,
    command: { id: 'builtin:schedule', createdAt: 0, name: 'schedule', prompt: '', description: '', projectPath: null }
  }) : null, [canSchedule, getLocale()])
  const commandEntries = useMemo(
    () => [...(scheduleCommand ? [scheduleCommand] : []), ...conclaveEntries(chatCommands, projectPaths)],
    [scheduleCommand, chatCommands, projectPaths, getLocale()]
  )
  const commandMenu = useChatCommandMenu({
    text,
    entries: commandEntries,
    agentLabel: agent ? agentLabel(agent) : '',
    setText,
    sendCommand: (command) => {
      if (command === '/schedule') {
        setText('')
        setScheduleOpen(true)
        return
      }
    }
  })
  // The agent will work in the first project picked.
  const mentionMenu = useChatMentionMenu({
    value,
    setText,
    setValue,
    roots: !remote || remoteWorkspaceSupported ? projectPaths : [],
    cwd: projectPaths[0] ?? null,
    ...workspaceScope,
    agent,
    onSchedule: canSchedule ? () => setScheduleOpen(true) : undefined
  })
  // Written out for the agent picked when it goes, which may not be the one picked before.
  const writtenMessage = agent ? writeMentionedText(value, agent) : { text, references: [] }
  const written = writtenMessage.text

  const provider = providerOf(agent)
  const key = agent ? keyFor(agent) : null
  useEffect(() => {
    if (!agent || !key || !rpc || !optionsSupported || key in catalogs || (remote && node?.status !== 'online')) return
    let current = true
    const settle = (catalog: ChatCatalog | null) => current && setCatalogs((known) => ({ ...known, [key]: catalog }))
    // Not through perform: an older core without the method just offers no models.
    rpc.call('conversations.chatCatalog', { agent, ...(remote ? { nodeId: remote, spaceId: space.id } : {}), ...(provider ? { modelProvider: provider.id } : {}) }).then(settle, () => settle(null))
    return () => { current = false }
  }, [agent, key, provider, rpc, optionsSupported, catalogs, remote, node?.status, space.id])

  const catalog = key ? catalogs[key] : null
  const pick = (agent ? picks[agent] : undefined) ?? {}
  const modelId = pick.model ?? catalog?.models.find((each) => each.isDefault)?.id ?? null
  const model = catalog?.models.find((each) => each.id === modelId)
  const efforts = model?.efforts ?? []
  // A mode the model or settings no longer allow falls back to that agent's available default.
  const offeredModes = agent ? startModes(agent, model) : []
  const chosenMode = agent ? modes[agent] : undefined
  // Looking into an issue starts where the agent only reads, as a group chat member does.
  const mode = agent ? (chosenMode && offeredModes.includes(chosenMode) ? chosenMode : defaultStartMode(agent, offeredModes)) : null
  const effort = pick.effort && (!catalog || efforts.includes(pick.effort)) ? pick.effort : null
  const agentPresets = agent ? agentDescriptor(agent).agentPresets : undefined
  const chosenPreset = agent ? presets[agent] : undefined
  const preset = agentPresets ? (chosenPreset && agentPresets.options.some((opt) => opt.id === chosenPreset) ? chosenPreset : agentPresets.defaultPreset) : null
  const settingsLoading = Boolean(initial && agent && optionsSupported && catalog === undefined)
  const canSend = !busy && !settingsLoading && (!remote || node?.status === 'online') && attached.uploading === 0 && agent !== null && (text.trim() !== '' || (imagesSupported && attached.images.length > 0))
  // The model a start would run, as quota windows name models; unknown until its catalog is in.
  const modelFor = (kind: AgentKind) => {
    const models = catalogs[keyFor(kind)]?.models ?? []
    const id = picks[kind]?.model ?? models.find((each) => each.isDefault)?.id
    return modelText(models.find((each) => each.id === id))
  }
  const choose = (next: { model?: string; effort?: string }) => {
    if (agent) setPicks({ ...picks, [agent]: next })
  }

  const chosen = {
    ...(optionsSupported ? { permissionMode: mode ?? undefined, ...(pick.model ? { model: pick.model } : {}), ...(effort ? { effort } : {}), ...(preset ? { agentPreset: preset } : {}) } : {}),
    ...(provider ? { modelProvider: provider.id } : {})
  }
  // A start on a provider spends its plan, not the agent's own quota.
  const quotaAllows = (kind: AgentKind) => Boolean(remote) || providerOf(kind) !== null || confirmQuota(kind, modelFor(kind))
  const where = { spaceId: space.id, projectPaths, ...(remote ? { nodeId: remote } : {}), ...(inWorktree ? { worktree: true } : {}), ...(startBranch ? { branch: startBranch } : {}) }
  // The page is how a chat start begins, as settings choose; a terminal start has its dialog.
  const create = (allowSchedule = false) => {
    if (!agent || (!allowSchedule && !quotaAllows(agent))) return Promise.resolve(null)
    return perform((rpc) => rpc.call('conversations.create', { agent, ...where,
      ...(rpc.features.includes('workspace-toolkits') ? { toolkit: { tabId: composerId, recipeId: assembly?.recipe?.id } } : {}), ...(deferStart ? { deferStart: true } : {}), ...startOptions(), ...chosen }))
  }
  const handleSchedule = async (notBefore: number | null, draftText: string): Promise<boolean> => {
    if (!agent) return false
    setBusy(true)
    try {
      const created = await create(true)
      if (!created) return false
      const message = draftText.trim()
      const run = await createSchedule({
        kind: 'conversation',
        conversationId: created.id,
        text: withMatterSnapshot(message, matter),
        references: messageReferences(writtenMessage, message),
        ...(attached.images.length ? { images: attached.images.map((img) => img.id) } : {})
      }, notBefore)
      if (!run) return false
      saveComposerDraft(composerId, EMPTY_DRAFT)
      useCore.setState((state) => ({ conversations: { ...state.conversations, [created.id]: created } }))
      completeConversationDraft(composerId, created)
      return true
    } finally {
      setBusy(false)
    }
  }
  // Open before launching; the first message keeps its own delivery and retry state.
  const sendRoomMention = useRoomMention()
  const send = async () => {
    if (!attached.images.length && written.trimStart().startsWith('@')) {
      const result = await sendRoomMention(written)
      if (result === 'sent') setText('')
      if (result !== 'ordinary') return
    }
    if (written.trim() === '/schedule') {
      setText('')
      setScheduleOpen(true)
      return
    }
    const expanded = commandMenu.expand(written)
    if (expanded !== null) {
      setText(expanded)
      return
    }
    if (!canSend) return
    setBusy(true)
    const created = await create()
    if (created) {
      const text = written.trim()
      if (await openWithFirstMessage(created, withMatterSnapshot(text, matter), imagesSupported ? attached.images : [], deferStart, messageReferences(writtenMessage, text), composerId)) saveComposerDraft(composerId, EMPTY_DRAFT)
      return
    }
    setBusy(false)
  }
  return (
    <section className="detail terminal-view conversation-view" aria-label={matter?.title ?? label ?? t('ConversationDraft.newConversation')}
      data-testid={assembly ? 'matter-workspace-ready' : label ? 'view-coauthor-draft' : undefined} data-matter-layout={assembly ? assembly.recipe?.preferredLayout ?? 'room' : undefined}>
      <header className="detail-header conversation-header">
        <span className="muted">{assembly ? t('MatterWorkspace.context') : t('ConversationDraft.newConversation')}</span>
        <div className="toolbar">
          <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} onClick={closeConversationDraft}><CloseIcon /></button>
        </div>
      </header>
      <div className="terminal-body">
        <div className="chat-view" data-width={width} {...typeface}>
          <div className="chat-list chat-draft">
            <div className="chat-draft-start">
              {matter ? <MatterDraftContext matter={matter} recipe={assembly?.recipe ?? null} /> :
                <h2 className="chat-draft-title">{label ?? (from ? t('ConversationDraft.startANewConversation') : t('ConversationDraft.chooseAnAgentToStart'))}</h2>}
              {!focusedDraft && <>
              <div className="chat-draft-agents" role="radiogroup" aria-label={t('WorkflowSettings.agentPick')}>
                {installed.map((kind) => {
                  const isSelected = agent === kind
                  return (
                    <div key={kind} className={`chat-draft-agent-wrapper ${isSelected ? 'selected' : ''}`}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className="chat-draft-agent"
                        disabled={busy}
                        onClick={() => setAgent(kind)}
                      >
                        <AgentIcon agent={kind} />
                        <span>{agentLabel(kind)}</span>
                        {providerOf(kind) ? <span className="chat-draft-agent-provider">{providerOf(kind)?.name}</span> : !remote && (
                          <>
                            {recommendation?.agent === kind && <RecommendedMark recommendation={recommendation} />}
                            <AgentQuotaHint agent={kind} model={modelFor(kind)} />
                          </>
                        )}
                      </button>
                    </div>
                  )
                })}
              </div>
              <p className="chat-draft-hint muted">
                {from ? t('ConversationDraft.usingTheConfigurationOfWithAFreshConversation', { value1: from.title }) : t('ConversationDraft.sendingTheFirstMessageCreatesTheConversationAnd')}
              </p>
              <OtherProjectsHint agent={agent} projectCount={projectPaths.length} />
              {<ConversationTip agent={agent} agents={installed.length} images={imagesSupported} />}
              </>}
              {sessionImportSupported && !label && (
                <ResumableDraftHint sessions={externalSessions} projectPaths={projectPaths} nodeId={remote} />
              )}
            </div>
            <RoomTranscript />
          </div>
          <div className="chat-dock">
            <div className="chat-dock-header chat-draft-projects">
              {remote ? <div className="draft-remote-directory">
                <input className="input mono" aria-label={t('Nodes.remoteDirectory')} placeholder={t('Nodes.remoteDirectory')} value={remoteDirectory} disabled={busy} onChange={event => setRemoteDirectory(event.target.value)} />
                {remoteWorkspaceSupported && <button type="button" className="button" disabled={busy} onClick={() => setBrowsing(true)}>
                  <FolderIcon />{t('Nodes.browseRemoteDirectory')}
                </button>}
                {browsing && remoteWorkspaceSupported && <FolderBrowserModal initialPath={remoteDirectory.trim()} nodeId={remote} spaceId={space.id} nodeLabel={node?.label ?? remote}
                  onSelect={path => { setRemoteDirectory(path); setBrowsing(false) }} onClose={() => setBrowsing(false)} />}
              </div>
                : <ProjectPicker projects={projectPaths.map((path) => ({ path, worktreePath: null }))} onChange={setProjectPaths} locked={busy} />}
              {branches.options?.git && (
                <DraftBranchPicker
                  options={branches.options}
                  picked={branch}
                  worktree={inWorktree}
                  locked={busy}
                  onOpen={branches.refresh}
                  onPick={setBranch}
                />
              )}
              {!remote && projectPaths.length > 0 && worktreesSupported && (
                <label
                  className="chat-draft-worktree"
                  data-tooltip-side="top"
                  data-tooltip={startBranchSupported
                    ? t('ConversationDraft.createABranchAndWorktreeForEachProject')
                    : t('ConversationDraft.createABranchAndWorktreeFromEachProject')}
                >{tr('ConversationDraft.newWorktree', { value1: <input type="checkbox" checked={worktree} disabled={busy} onChange={(event) => setWorktree(event.target.checked)} /> })}</label>
              )}
            </div>
            <div
              className="chat-input-card"
              data-working={busy || undefined}
              onDragOver={imagesSupported ? attached.handlers.onDragOver : undefined}
              onDrop={imagesSupported ? attached.handlers.onDrop : undefined}
            >
              {commandMenu.menu}
              {mentionMenu.menu}
              {imagesSupported && <ChatImageStrip images={attached.images} uploading={attached.uploading} onRemove={attached.remove} />}
              <MentionField
                value={value}
                setValue={setValue}
                {...commandMenu.inputProps}
                {...mentionMenu.inputProps}
                autoFocus
                readOnly={busy}
                aria-label={t('ConversationDraft.firstMessage')}
                placeholder={!agent ? t('ConversationDraft.chooseAnAgentAboveFirst') : t('ConversationDraft.sendTheFirstMessageToEnterToSend', { value1: agentLabel(agent) })}
                onPasteCapture={imagesSupported ? attached.handlers.onPaste : undefined}
                onKeyDownCapture={(event) => {
                  if (commandMenu.onKeyDown(event) || mentionMenu.onKeyDown(event) || !sendsMessage(event)) return
                  event.preventDefault()
                  void send()
                }}
              />
              <div className="chat-options">
                {imagesSupported && <ChatAddMenu disabled={busy} onAdd={attached.add} />}
                {focusedDraft && <select className="input node-picker composer-node-picker" aria-label={t('WorkflowSettings.agentPick')} value={agent ?? ''} disabled={busy} onChange={event => {
                  const kind = AGENT_KINDS.find(candidate => candidate === event.target.value)
                  if (kind) setAgent(kind)
                }}>
                  {installed.map(kind => <option key={kind} value={kind}>{agentLabel(kind)}</option>)}
                </select>}
                {(nodes.length > 0 || remote) && <select className="input node-picker composer-node-picker" aria-label={t('Nodes.target')} data-testid="draft-node" value={nodeId} disabled={busy} onChange={event => {
                  const next = event.target.value
                  setNodeId(next)
                  setRemoteDirectory('')
                  setAgent(defaultAgentKind ?? null)
                  setProviderId(next === 'local' ? initial?.modelProvider ?? space.modelProvider ?? null : null)
                  setPicks({})
                }}>
                  <option value="local">{localNodeLabel()}</option>
                  {remote && !node && <option value={remote} disabled>{remote}</option>}
                  {nodes.map(entry => <option key={entry.id} value={entry.id} disabled={entry.status !== 'online'}>{entry.label + (entry.status === 'online' ? '' : ' · ' + t(`Matter.node${entry.status}`))}</option>)}
                </select>}
                {agent && (
                  <span data-testid="draft-provider" className="draft-provider-picker"><ProviderPicker agent={agent} value={providerId} disabled={busy} providers={providers} manage={!remote} onChange={(next) => {
                    // Models differ between accounts, so what was picked for the old one goes.
                    setProviderId(next)
                    setPicks({})
                  }} /></span>
                )}
                {agent && optionsSupported && (
                  <>
                    <ChatPicker
                      label={t('ChatHandoff.permissionMode')}
                      value={mode}
                      placeholder={t('ChatHandoff.permissionMode')}
                      options={modeOptions(agent, offeredModes)}
                      tone={modeTone(mode)}
                      disabled={busy}
                      onChange={(value) => {
                        const picked = ChatPermissionMode.safeParse(value)
                        if (picked.success) setModes({ ...modes, [agent]: picked.data })
                      }}
                    />
                    {agentPresets && (
                      <ChatPicker
                        label={t('ChatOptionsBar.agentPreset')}
                        value={preset}
                        placeholder={t('ChatOptionsBar.agentPreset')}
                        options={agentPresets.options.map((option) => ({ value: option.id, label: option.label, description: option.description }))}
                        disabled={busy}
                        onChange={(value) => setPresets({ ...presets, [agent]: value })}
                      />
                    )}
                    <span className="chat-dock-spacer" />
                    {catalog === undefined && <span className="chat-options-note muted">{t('AgentModelPicker.loadingModels')}</span>}
                    {catalog && (
                      <ChatModelPicker
                        models={catalog.models.map((each) => ({ value: each.id, label: each.label, description: each.description, efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })) }))}
                        model={modelId}
                        effort={effort}
                        disabled={busy}
                        onModel={(value) => {
                          const next = catalog.models.find((each) => each.id === value)
                          // An effort the new model does not take goes with the old one.
                          if (next) choose({ model: next.id, effort: pick.effort && next.efforts.includes(pick.effort) ? pick.effort : undefined })
                        }}
                        onEffort={(value) => choose({ ...pick, effort: value })}
                      />
                    )}
                  </>
                )}
                {canSchedule && (
                  <ScheduleSendButton
                    text={written}
                    references={writtenMessage.references}
                    images={attached.images.map((img) => img.id)}
                    disabledReason={
                      busy && agent ? (inWorktree ? t('ConversationDraft.creatingWorktreeAndStarting', { value1: agentLabel(agent) }) : t('ChatComposer.starting', { value1: agentLabel(agent) }))
                        : attached.uploading > 0 ? t('ChatComposer.imagesAreStillUploading')
                        : attached.images.length > 0 && !scheduleImagesSupported ? t('ChatComposer.thisCoreCannotScheduleMessagesWithImagesYet')
                        : null
                    }
                    open={scheduleOpen}
                    onOpenChange={setScheduleOpen}
                    onScheduleCustom={handleSchedule}
                  />
                )}
                <button
                  type="button"
                  className="chat-input-button" data-tooltip-side="top-end"
                  aria-label={t('ChatComposer.sendEnter')}
                  data-tooltip={busy && agent ? (inWorktree ? t('ConversationDraft.creatingWorktreeAndStarting', { value1: agentLabel(agent) }) : t('ChatComposer.starting', { value1: agentLabel(agent) })) : t('ChatComposer.sendEnter')}
                  disabled={!canSend}
                  onClick={() => void send()}
                >
                  <EnterIcon />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
