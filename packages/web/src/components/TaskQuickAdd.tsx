import { getLocale, t, tr } from '../i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { GENERAL_TEMPLATE_ID, type AgentKind } from '@conclave/protocol'
import { activeSpaceSnapshot, perform, selectConversation, setNewTaskOpen, useActiveSpace, useCore } from '../core-store'
import { defaultAgent } from '../default-agent'
import { canPickFolder, pickFolder } from '../desktop-bridge'
import { currentInstalledAgents, useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { latestProjects } from '../task-board'
import { activeBoardTasks, detectOmnibarUrl } from '../workbench-filter'
import { ChatPicker } from './ChatPicker'
import { startOptions } from './ConversationActions'
import { AgentIcon, FolderIcon, LinkIcon, SparkIcon } from './icons'
import { parentDir, projectName, projectNames } from './ProjectPicker'

type QuickAdd = {
  open: boolean
  title: string
  repos: readonly string[] | null
  agent: AgentKind | null | undefined
  triage: boolean
}
const useQuickAdd = create<QuickAdd>(() => ({
  open: false,
  title: '',
  repos: null,
  agent: undefined,
  triage: false
}))

export function openQuickAdd(): void {
  const state = useCore.getState()
  const { space } = activeSpaceSnapshot(state)
  const scopedTasks = activeBoardTasks(Object.values(state.tasks), space.id)
  useQuickAdd.setState((s) => ({
    open: true,
    repos: s.repos ?? (space.projectPaths.length > 0 ? [...space.projectPaths] : latestProjects(scopedTasks)),
    agent: s.agent === undefined ? (space.defaultAgent ?? defaultAgent(state.tasks, state.conversations)) : s.agent
  }))
}

export function TaskQuickAdd({ onCreated }: { onCreated: (id: string) => void }) {
  const { open, title, repos, agent, triage } = useQuickAdd()
  const connected = useCore((s) => s.connection === 'connected')
  const urlResolveSupported = useCore((s) => s.rpc?.features.includes('source-resolve-url') ?? false)
  const { space, template } = useActiveSpace()
  const editor = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [busy, setBusy] = useState(false)
  const fold = useCallback(() => useQuickAdd.setState({ open: false }), [])

  const triageLabel = t('Triage.tab')
  const detectedUrl = urlResolveSupported ? detectOmnibarUrl(title) : null
  const omnibarPlaceholder = !urlResolveSupported
    ? t('TaskQuickAdd.whatNeedsDoingOneSentenceIsEnough')
    : template.templateId !== GENERAL_TEMPLATE_ID && template.urlMatchers.length > 0
      ? t('Omnibar.placeholderCustom', {
          matchers: template.urlMatchers
            .slice(0, 3)
            .map((m) => m.label)
            .join(' / ')
        })
      : space.sourceBindings !== null && space.sourceBindings.length === 0
        ? t('Omnibar.placeholderLocal')
        : t('Omnibar.placeholder')

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && !editor.current?.contains(event.target) && !event.target.closest('[role="menu"]')) fold()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, fold])

  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [title, open])

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  if (!open) {
    return (
      <button type="button" className="task-quick-add-row" onClick={openQuickAdd}>
        {tr('TaskQuickAdd.writeATask', { value1: <kbd>N</kbd> })}
      </button>
    )
  }

  const draft = { title: title.trim(), repos: repos ?? [], agent: agent ?? null }

  const importDetectedUrl = async (asTriage: boolean) => {
    if (!detectedUrl || busy || !connected) return
    setBusy(true)
    const created = await perform((rpc) =>
      rpc.call('sources.importUrl', {
        url: detectedUrl,
        spaceId: space.id,
        triage: asTriage,
        repos: [...draft.repos],
        agent: draft.agent
      })
    )
    setBusy(false)
    if (!created) return
    useQuickAdd.setState({ title: '' })
    onCreated(created.id)
    input.current?.focus()
  }

  const investigateDetectedUrl = async () => {
    const chosenAgent = draft.agent ?? space.defaultAgent ?? currentInstalledAgents()[0] ?? null
    if (!detectedUrl || !chosenAgent || busy || !connected) return
    setBusy(true)
    const opened = await perform((rpc) =>
      rpc.call('sources.investigateUrl', {
        url: detectedUrl,
        agent: chosenAgent,
        spaceId: space.id,
        projectPaths: [...draft.repos],
        ...startOptions(),
        ...(space.modelProvider ? { modelProvider: space.modelProvider } : {})
      })
    )
    setBusy(false)
    if (!opened) return
    useQuickAdd.setState({ open: false, title: '' })
    useCore.setState((s) => ({ conversations: { ...s.conversations, [opened.id]: opened } }))
    selectConversation(opened.id)
  }

  const createTask = async () => {
    if (!draft.title || busy || !connected) return
    if (detectedUrl) {
      await importDetectedUrl(triage)
      return
    }
    setBusy(true)
    const task = await perform((rpc) =>
      rpc.call('tasks.create', {
        title: draft.title,
        spaceId: space.id,
        triage,
        repos: [...draft.repos],
        agent: draft.agent
      })
    )
    setBusy(false)
    if (!task) return
    useQuickAdd.setState({ title: '' })
    onCreated(task.id)
    input.current?.focus()
  }

  return (
    <div ref={editor} className="task-quick-add" aria-busy={busy}>
      <textarea
        ref={input}
        className="task-quick-add-title"
        rows={1}
        aria-label={t('TaskQuickAdd.newTaskTitle')}
        placeholder={omnibarPlaceholder}
        value={title}
        maxLength={300}
        onChange={(event) => useQuickAdd.setState({ title: event.target.value.replace(/\n/g, ' ') })}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && event.shiftKey) {
            event.preventDefault()
            useQuickAdd.setState({ open: false, title: '' })
            setNewTaskOpen(true, draft)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            void createTask()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            fold()
          }
        }}
      />

      {detectedUrl && (
        <div className="omnibar-url-bar" role="region" aria-label={t('Omnibar.detectedUrl')}>
          <span className="omnibar-url-badge">
            <LinkIcon />
            <span>{t('Omnibar.detectedUrl')}</span>
          </span>
          <div className="omnibar-url-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void investigateDetectedUrl()}
            >
              <SparkIcon />
              {t('Omnibar.pullAndAnalyze')}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void importDetectedUrl(false)}
            >
              {t('Omnibar.pullToBoard')}
            </button>
            <button
              type="button"
              className="button ghost"
              disabled={busy}
              onClick={() => void importDetectedUrl(true)}
            >
              {t('Omnibar.saveToTriage', { triage: triageLabel })}
            </button>
          </div>
        </div>
      )}

      <div className="task-quick-add-picks">
        <ProjectPick repos={draft.repos} />
        <AgentPick agent={draft.agent} />
        <button
          type="button"
          className="task-board-chip omnibar-triage-toggle"
          aria-pressed={triage}
          onClick={() => useQuickAdd.setState({ triage: !triage })}
        >
          {t('Omnibar.triageMode', { triage: triageLabel })}
        </button>
      </div>
      <div className="task-quick-add-hint">
        <span>{tr('TaskQuickAdd.create', { value1: <kbd>↵</kbd> })}</span>
        <span>{tr('TaskQuickAdd.moreOptions', { value1: <kbd>⇧↵</kbd> })}</span>
        <span>{tr('TaskQuickAdd.collapse', { value1: <kbd>Esc</kbd> })}</span>
      </div>
    </div>
  )
}

function ProjectPick({ repos }: { repos: readonly string[] }) {
  const [recent, setRecent] = useState<readonly string[]>([])
  useEffect(() => {
    void perform((rpc) => rpc.call('projects.recent', {})).then((found) => setRecent(found ?? []))
  }, [])
  const current = repos.join('\n')
  const browse = async () => {
    const picked = await pickFolder(repos[0] ? parentDir(repos[0]) : undefined)
    if (picked) useQuickAdd.setState({ repos: [picked] })
  }
  const folder = <FolderIcon />
  const singles = [...new Set([...repos, ...recent])]
  return (
    <ChatPicker
      label={t('TaskQuickAdd.projectsForNewTask')}
      value={current}
      placeholder={t('TaskQuickAdd.chooseProject')}
      placement="below"
      options={[
        ...(repos.length > 1 ? [{ value: current, label: projectNames(repos), description: repos.join('、'), icon: folder }] : []),
        ...singles.map((each) => ({ value: each, label: projectName(each), description: each, icon: folder })),
        { value: '', label: t('TaskQuickAdd.noProjectChooseLater'), icon: folder }
      ]}
      onChange={(value) => useQuickAdd.setState({ repos: value ? value.split('\n') : [] })}
      footer={canPickFolder() ? (close) => (
        <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void browse() }}>{t('ChatProjects.chooseFolder')}</button>
      ) : undefined}
    />
  )
}

function AgentPick({ agent }: { agent: AgentKind | null }) {
  const installed = useInstalledAgents()
  const choices = agent && !installed.includes(agent) ? [...installed, agent] : installed
  return (
    <ChatPicker
      label={t('TaskQuickAdd.agentForNewTask')}
      value={agent ?? ''}
      placeholder={t('AgentPicker.chooseAgent')}
      placement="below"
      options={[
        ...choices.map((each) => ({ value: each, label: agentLabel(each), icon: <AgentIcon agent={each} />, description: installed.includes(each) ? null : t('AgentPicker.notInstalled') })),
        { value: '', label: t('TaskQuickAdd.chooseLater'), icon: <AgentIcon agent={null} /> }
      ]}
      onChange={(value) => useQuickAdd.setState({ agent: choices.find((each) => each === value) ?? null })}
    />
  )
}
