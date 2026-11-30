import { getLocale, localized, t, tr } from '../i18n'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import { AGENT_KINDS, DEFAULT_INSTANCE, translatedText, type AgentKind, type SourceDescriptor, type SourceInbox, type Task, type WorkbenchField, type WorkbenchTemplate } from '@conclave/protocol'
import { timeAgo } from '../conversation-state'
import { activeSpaceSnapshot, selectConversation, selectTask, setInboxOpen, setNewTaskOpen, setSettingsOpen, perform, useActiveSpace, useCore } from '../core-store'
import { defaultAgent } from '../default-agent'
import { currentInstalledAgents } from '../installed-agents'
import { agentLabel, STATUS_LABEL } from '../labels'
import { TASK_SORTS, usePreferences, type Preferences } from '../preferences'
import { TASK_SHORTCUT_LABEL } from '../shortcut-keys'
import { activeInboxes, inboxKey } from '../source-inboxes'
import { boardColumns, boardProjects, type BoardColumn, type BoardFilter, type TaskSort } from '../task-board'
import { workbenchPresentation } from '../workbench-presentation'
import { waitingOn } from '../task-waiting'
import { saveTaskText } from '../unsaved-edits'
import {
  activeBoardTasks,
  archivedTasksForSpace,
  detectOmnibarUrl,
  filterInboxesForSpace,
  filterSourcesForSpace,
  triageTasksForSpace
} from '../workbench-filter'
import { AgendaDigestView } from './AgendaDigestView'
import { AgendaSourceChannel } from './AgendaSourceChannel'
import { AgendaTriagePanel } from './AgendaTriagePanel'
import { ChatPicker } from './ChatPicker'
import { startOptions } from './ConversationActions'
import { menuPoint, type MenuPoint } from './ContextMenu'
import { AgentIcon, ArchiveIcon, CloseIcon, LinkIcon, SparkIcon } from './icons'
import { projectName, projectNames } from './ProjectPicker'
import { StatusIcon } from './StatusIcon'
import { cardAction, TaskContextMenu, useChatTurn } from './TaskActions'
import { TaskAlerts } from './TaskAlerts'
import { openQuickAdd, TaskQuickAdd } from './TaskQuickAdd'
import { TitleEditor } from './TitleEditor'
import { TaskActivity } from './TaskActivity'
import { TaskDependencies } from './TaskDependencies'
import { useTaskActivity } from '../work-activity'

export type AgendaChannel = 'all' | 'local' | 'triage' | 'digest' | `source:${string}`
export type AgendaViewMode = 'board' | 'list'

export function BoardCrumb() {
  const { template } = useActiveSpace()
  return (
    <span className="board-crumb">
      <button type="button" className="board-crumb-link" data-tooltip={t('TaskBoard.backToTaskBoardEsc')} onClick={() => selectTask(null)}>
        {template.builtin ? t('GitInspector.task') : workbenchPresentation(template).itemsLabel}
      </button>
      <span className="board-crumb-sep" aria-hidden="true">/</span>
    </span>
  )
}

const SORT_LABEL: Record<TaskSort, string> = localized(() => ({
  recent: t('TaskBoard.byRecentActivity'),
  created: t('TaskBoard.byCreationTime'),
  title: t('TaskBoard.byTitle')
}))

type AgendaFilter = BoardFilter & { allDone: boolean; channel: AgendaChannel }
const initialFilter: AgendaFilter = {
  query: '',
  project: null,
  agent: null,
  allDone: false,
  channel: 'all'
}

const useBoardFilters = create<ReadonlyMap<string, AgendaFilter>>()(() => new Map())

function updateFilter(spaceId: string, patch: Partial<AgendaFilter>): void {
  useBoardFilters.setState((filters) => new Map(filters).set(spaceId, { ...initialFilter, ...filters.get(spaceId), ...patch }), true)
}

export function setAgendaChannel(channel: AgendaChannel): void {
  updateFilter(activeSpaceSnapshot().space.id, { channel })
}

export function TaskBoard() {
  const active = useActiveSpace()
  return <SpaceTaskBoard key={active.space.id} {...active} />
}

function SpaceTaskBoard({ space, template }: ReturnType<typeof useActiveSpace>) {
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const sources = useCore((s) => s.sources)
  const inboxes = useCore((s) => s.inboxes)
  const inboxOpen = useCore((s) => s.inboxOpen)
  const inboxTabWanted = useCore((s) => s.inboxTab)
  const pluginsSupported = useCore((s) => s.rpc?.features.includes('plugins') ?? false)
  const urlResolveSupported = useCore((s) => s.rpc?.features.includes('source-resolve-url') ?? false)
  const archiveSupported = useCore((s) => s.rpc === null || s.rpc.features.includes('task-archive'))
  const presentation = workbenchPresentation(template)
  const view = usePreferences((p) => Object.hasOwn(p.agendaViews, space.id) ? p.agendaViews[space.id] : undefined)
  const viewMode = view?.mode ?? presentation.itemsView
  const sort = usePreferences((p) => view?.sort ?? p.taskSort)
  const abandoned = usePreferences((p) => view?.showAbandoned ?? p.showAbandonedTasks)
  const filter = useBoardFilters((filters) => filters.get(space.id) ?? initialFilter)
  const setFilter = useCallback((patch: Partial<AgendaFilter>) => updateFilter(space.id, patch), [space.id])
  const setView = (patch: Preferences['agendaViews'][string]) => usePreferences.setState((p) => ({
    agendaViews: { ...p.agendaViews, [space.id]: { ...p.agendaViews[space.id], ...patch } }
  }))

  const rawTasks = useMemo(() => Object.values(tasks), [tasks, getLocale()])
  const allTasks = useMemo(() => activeBoardTasks(rawTasks, space.id), [rawTasks, space.id])
  const triageTasks = useMemo(() => triageTasksForSpace(rawTasks, space.id), [rawTasks, space.id])
  const archivedTasks = useMemo(() => archivedTasksForSpace(rawTasks, space.id), [rawTasks, space.id])
  const scopedSources = useMemo(() => filterSourcesForSpace(sources, space), [sources, space])
  const scopedInboxes = useMemo(() => filterInboxesForSpace(inboxes, space), [inboxes, space])
  const sourceList = scopedSources ?? []
  const activeSourceInboxes = useMemo(() => activeInboxes(scopedSources, scopedInboxes), [scopedSources, scopedInboxes])
  const triageLabel = t('Triage.tab')

  // If opened via legacy setInboxOpen(true), focus the matching active source channel automatically.
  useEffect(() => {
    if (!inboxOpen) return
    const targetProvider = inboxTabWanted?.split('/')[0] ?? activeSourceInboxes[0]?.inbox.provider ?? sourceList[0]?.provider
    if (targetProvider) {
      setFilter({ channel: `source:${targetProvider}` })
    }
    setInboxOpen(false)
  }, [inboxOpen, inboxTabWanted, activeSourceInboxes, sourceList, setFilter])

  const selectedSourceProvider = filter.channel.startsWith('source:') ? filter.channel.slice('source:'.length) : null
  const selectedSource = selectedSourceProvider
    ? sourceList.find((entry) => entry.provider === selectedSourceProvider) ?? null
    : null

  useEffect(() => {
    if (selectedSourceProvider && sources !== null && !selectedSource) {
      setFilter({ channel: 'all' })
    }
  }, [selectedSourceProvider, sources, selectedSource, setFilter])

  const channelTasks = useMemo(() => {
    if (filter.channel === 'local') {
      return allTasks.filter((task) => !task.source)
    }
    if (selectedSourceProvider) {
      return allTasks.filter((task) => task.source?.provider === selectedSourceProvider)
    }
    return allTasks
  }, [allTasks, filter.channel, selectedSourceProvider])

  const headerUrl = urlResolveSupported ? detectOmnibarUrl(filter.query) : null
  const effectiveFilter = useMemo(
    () => (headerUrl ? { ...filter, query: '' } : filter),
    [filter, headerUrl]
  )

  const columns = useMemo(
    () => boardColumns(channelTasks, effectiveFilter, sort, { abandoned, allDone: filter.allDone }),
    [channelTasks, effectiveFilter, sort, abandoned, getLocale()]
  )

  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [channelHubOpen, setChannelHubOpen] = useState(false)
  const [urlBusy, setUrlBusy] = useState(false)
  const menuTask = menu ? tasks[menu.id] : undefined
  const narrowed = effectiveFilter.query.trim() !== '' || filter.project !== null || filter.agent !== null
  const now = Date.now()
  const [freshId, setFreshId] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'n' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"], dialog')) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      if (filter.channel === 'all' || filter.channel === 'local') {
        openQuickAdd()
      } else {
        setNewTaskOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [filter.channel])

  const localCount = useMemo(
    () => allTasks.filter((task) => !task.source && task.status !== 'done' && task.status !== 'abandoned').length,
    [allTasks]
  )
  const openTotalCount = useMemo(
    () => allTasks.filter((task) => task.status !== 'done' && task.status !== 'abandoned').length,
    [allTasks]
  )
  const waitingRemoteEntries = activeSourceInboxes.filter((entry) => entry.inbox.items.length > 0)
  const totalRemoteWaiting = waitingRemoteEntries.reduce((sum, entry) => sum + entry.inbox.items.length, 0)

  const investigateHeaderUrl = async () => {
    const chosenAgent = space.defaultAgent ?? defaultAgent(tasks, conversations) ?? currentInstalledAgents()[0] ?? null
    if (!headerUrl || !chosenAgent || urlBusy) return
    setUrlBusy(true)
    try {
      const opened = await perform((rpc) =>
        rpc.call('sources.investigateUrl', {
          url: headerUrl,
          agent: chosenAgent,
          spaceId: space.id,
          projectPaths: [...space.projectPaths],
          ...startOptions(),
          ...(space.modelProvider ? { modelProvider: space.modelProvider } : {})
        })
      )
      if (opened) {
        setFilter({ query: '' })
        useCore.setState((s) => ({ conversations: { ...s.conversations, [opened.id]: opened } }))
        selectConversation(opened.id)
      }
    } finally {
      setUrlBusy(false)
    }
  }

  const importHeaderUrl = async (asTriage: boolean) => {
    if (!headerUrl || urlBusy) return
    setUrlBusy(true)
    try {
      const created = await perform((rpc) =>
        rpc.call('sources.importUrl', {
          url: headerUrl,
          spaceId: space.id,
          triage: asTriage,
          repos: [...space.projectPaths],
          agent: space.defaultAgent ?? defaultAgent(tasks, conversations)
        })
      )
      if (created) {
        setFilter({ query: '', ...(asTriage ? { channel: 'triage' } : {}) })
        setFreshId(created.id)
        if (!asTriage) selectTask(created.id)
      }
    } finally {
      setUrlBusy(false)
    }
  }

  const renderCard = (task: Task) => (
    <TaskCard
      key={task.id}
      task={task}
      template={template}
      tasks={tasks}
      now={now}
      fresh={freshId === task.id}
      renaming={renamingId === task.id}
      menuOpen={menu?.id === task.id}
      onRenamed={() => setRenamingId(null)}
      onMenu={(at) => setMenu({ id: task.id, at })}
    />
  )
  const showEarlier = () => setFilter({ allDone: true })

  const renderTrackedItems = (allowQuickAdd: boolean) =>
    viewMode === 'list' ? (
      <div className="agenda-list-view" data-workbench={presentation.home ?? undefined}>
        {allowQuickAdd && (
          <div className="agenda-list-quick-add">
            <TaskQuickAdd onCreated={setFreshId} />
          </div>
        )}
        {columns.map((column) => (
          <ListGroup key={column.status} column={column} narrowed={narrowed} onShowEarlier={showEarlier}>
            {column.tasks.map(renderCard)}
          </ListGroup>
        ))}
      </div>
    ) : (
      <TaskDependencies columns={columns}>
        <div className="task-board-columns">
          {columns.map((column) => (
            <Column
              key={column.status}
              column={column}
              narrowed={narrowed}
              onShowEarlier={showEarlier}
              top={allowQuickAdd && column.status === 'pending' && <TaskQuickAdd onCreated={setFreshId} />}
              action={
                archiveSupported && column.status === 'done' && column.total > 0 ? (
                  <button
                    type="button"
                    className="task-board-archive-done"
                    title={t('Archive.archiveCompleted')}
                    onClick={() => void perform((rpc) => rpc.call('tasks.archiveCompleted', { spaceId: space.id }))}
                  >
                    <ArchiveIcon />
                    <span>{t('Archive.archiveCompleted')}</span>
                  </button>
                ) : null
              }
            >
              {column.tasks.map(renderCard)}
            </Column>
          ))}
        </div>
      </TaskDependencies>
    )

  return (
    <section className="task-board" aria-label={template.builtin ? t('GitInspector.task') : presentation.itemsLabel}>
      <header className="task-board-header">
        <h2>{presentation.itemsLabel}</h2>
        <input
          className="input task-board-search"
          type="search"
          aria-label={t('DependencyPicker.searchTasks')}
          placeholder={urlResolveSupported ? t('TaskBoard.searchOrPasteUrl') : t('TaskBoard.titleSourceKeyOrTaskId')}
          value={filter.query}
          onChange={(event) => setFilter({ query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && headerUrl && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void investigateHeaderUrl()
            }
          }}
        />
        <ProjectFilter tasks={channelTasks} value={filter.project} onChange={(project) => setFilter({ project })} />
        <AgentFilter tasks={channelTasks} value={filter.agent} onChange={(agent) => setFilter({ agent })} />
        <span className="task-board-spacer" />
        <div className="agenda-view-switch" role="group" aria-label={t('Agenda.viewMode')}>
          <button
            type="button"
            className="agenda-view-btn"
            aria-pressed={viewMode === 'board'}
            onClick={() => setView({ mode: 'board' })}
          >
            {t('Agenda.viewBoard')}
          </button>
          <button
            type="button"
            className="agenda-view-btn"
            aria-pressed={viewMode === 'list'}
            onClick={() => setView({ mode: 'list' })}
          >
            {t('Agenda.viewList')}
          </button>
        </div>
        <button
          type="button"
          className="task-board-chip"
          aria-pressed={abandoned}
          onClick={() => setView({ showAbandoned: !abandoned })}
        >
          {t('ChatRequestCards.cancelled')}
        </button>
        <SortButton value={sort} onChange={(sort) => setView({ sort })} />
        <button type="button" className="button primary task-board-new" onClick={() => setNewTaskOpen(true)}>
          {tr('TaskBoard.newTask', { value1: <span className="task-board-key">{TASK_SHORTCUT_LABEL}</span> })}
        </button>
      </header>

      {headerUrl && (
        <div className="omnibar-url-bar task-board-url-banner" role="region" aria-label={t('Omnibar.detectedUrl')}>
          <span className="omnibar-url-badge">
            <LinkIcon />
            <span>{t('Omnibar.detectedUrl')}</span>
          </span>
          <div className="omnibar-url-actions">
            <button
              type="button"
              className="button primary"
              disabled={urlBusy}
              onClick={() => void investigateHeaderUrl()}
            >
              <SparkIcon />
              {t('Omnibar.pullAndAnalyze')}
            </button>
            <button
              type="button"
              className="button"
              disabled={urlBusy}
              onClick={() => void importHeaderUrl(false)}
            >
              {t('Omnibar.pullToBoard')}
            </button>
            <button
              type="button"
              className="button ghost"
              disabled={urlBusy}
              onClick={() => void importHeaderUrl(true)}
            >
              {t('Omnibar.saveToTriage', { triage: triageLabel })}
            </button>
          </div>
        </div>
      )}

      <nav className="agenda-channel-bar" aria-label={t('Agenda.channels')}>
        <button
          type="button"
          className="agenda-channel-tab"
          aria-pressed={filter.channel === 'all'}
          onClick={() => setFilter({ channel: 'all' })}
        >
          <span>{t('Agenda.all')}</span>
          {openTotalCount > 0 && <span className="agenda-channel-count">{openTotalCount}</span>}
        </button>

        <button
          type="button"
          className="agenda-channel-tab"
          aria-pressed={filter.channel === 'local'}
          onClick={() => setFilter({ channel: 'local' })}
        >
          <span>{t('Agenda.local')}</span>
          {localCount > 0 && <span className="agenda-channel-count">{localCount}</span>}
        </button>

        <button
          type="button"
          className="agenda-channel-tab"
          aria-pressed={filter.channel === 'triage'}
          onClick={() => setFilter({ channel: 'triage' })}
        >
          <span>{triageLabel}</span>
          {triageTasks.length > 0 && <span className="agenda-channel-count">{triageTasks.length}</span>}
        </button>

        {sourceList.map((source) => {
          const box = scopedInboxes[inboxKey({ provider: source.provider, instance: DEFAULT_INSTANCE })]
          const connected = Boolean(box?.active)
          const failed = Boolean(box?.problem)
          const remoteCount = box?.items.length ?? 0
          const trackedActiveCount = allTasks.filter(
            (task) => task.source?.provider === source.provider && task.status !== 'done' && task.status !== 'abandoned'
          ).length
          const badgeCount = remoteCount + trackedActiveCount
          const tabKey: AgendaChannel = `source:${source.provider}`
          return (
            <button
              key={source.provider}
              type="button"
              className="agenda-channel-tab"
              aria-pressed={filter.channel === tabKey}
              onClick={() => setFilter({ channel: tabKey })}
            >
              <span
                className="agenda-channel-dot"
                data-connected={connected || undefined}
                data-error={failed || undefined}
                aria-hidden="true"
              />
              <span>{source.name}</span>
              {badgeCount > 0 && <span className="agenda-channel-count">{badgeCount}</span>}
            </button>
          )
        })}

        {archiveSupported && (
          <button
            type="button"
            className="agenda-channel-tab"
            aria-pressed={filter.channel === 'digest'}
            onClick={() => setFilter({ channel: 'digest' })}
          >
            <span>{t('Archive.tab')}</span>
            {archivedTasks.length > 0 && <span className="agenda-channel-count">{archivedTasks.length}</span>}
          </button>
        )}

        {(space.sourceBindings === null || space.sourceBindings.length > 0) && (
          <button
            type="button"
            className="agenda-channel-more"
            data-tooltip={t('Agenda.addChannelHint')}
            onClick={() => setChannelHubOpen(true)}
          >
            {t('Agenda.addChannel')}
          </button>
        )}
      </nav>

      {filter.channel === 'all' && totalRemoteWaiting > 0 && (
        <div className="agenda-remote-banner" role="region" aria-label={t('Agenda.channels')}>
          <span className="muted">{t('Agenda.remoteBanner', { value1: totalRemoteWaiting })}</span>
          <div className="agenda-remote-banner-pills">
            {waitingRemoteEntries.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className="task-board-chip"
                onClick={() => setFilter({ channel: `source:${entry.inbox.provider}` })}
              >
                <span>{entry.name}</span>
                <span className="agenda-channel-count">{entry.inbox.items.length}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {filter.channel === 'all' && activeSourceInboxes.length === 0 && sourceList.length > 0 && (
        <div className="agenda-remote-banner" role="region" aria-label={t('Agenda.channels')}>
          <span className="muted">{t('Agenda.quickConnectHint')}</span>
          <div className="agenda-remote-banner-pills">
            {sourceList.map((source) => (
              <button
                key={source.provider}
                type="button"
                className="task-board-chip"
                onClick={() => setFilter({ channel: `source:${source.provider}` })}
              >
                {t('Agenda.quickConnectAction', { value1: source.name })}
              </button>
            ))}
          </div>
        </div>
      )}

      {filter.channel === 'triage' ? (
        <AgendaTriagePanel items={triageTasks} triageLabel={triageLabel} onPromoted={setFreshId} />
      ) : filter.channel === 'digest' ? (
        <AgendaDigestView />
      ) : selectedSource ? (
        <AgendaSourceChannel
          source={selectedSource}
          inbox={scopedInboxes[inboxKey({ provider: selectedSource.provider, instance: DEFAULT_INSTANCE })]}
          query={headerUrl ? '' : filter.query}
          trackedCount={channelTasks.length}
          trackedContent={renderTrackedItems(false)}
        />
      ) : (
        renderTrackedItems(true)
      )}

      {menu && menuTask && (
        <TaskContextMenu task={menuTask} at={menu.at} onClose={closeMenu} onRename={() => setRenamingId(menuTask.id)} />
      )}

      {channelHubOpen && (
        <AgendaChannelModal
          sources={sources}
          inboxes={inboxes}
          pluginsSupported={pluginsSupported}
          onSelectChannel={(provider) => {
            setChannelHubOpen(false)
            setFilter({ channel: `source:${provider}` })
          }}
          onClose={() => setChannelHubOpen(false)}
        />
      )}
    </section>
  )
}

const BUILTIN_CHANNELS = [
  { provider: 'github', name: 'GitHub', descKey: 'Agenda.builtinGithubDesc' },
  { provider: 'gitlab', name: 'GitLab', descKey: 'Agenda.builtinGitlabDesc' },
  { provider: 'jira', name: 'Jira', descKey: 'Agenda.builtinJiraDesc' }
] as const

function AgendaChannelModal({
  sources,
  inboxes,
  pluginsSupported,
  onSelectChannel,
  onClose
}: {
  sources: readonly SourceDescriptor[] | null
  inboxes: Readonly<Record<string, SourceInbox>>
  pluginsSupported: boolean
  onSelectChannel: (provider: string) => void
  onClose: () => void
}) {
  const ids = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const sourceList = sources ?? []
  const missingBuiltins = sources !== null && !BUILTIN_CHANNELS.some((entry) => sourceList.some((s) => s.provider === entry.provider))

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open && typeof element.showModal === 'function') {
      element.showModal()
    }
    return () => element?.close()
  }, [])

  const onBackdrop = (event: MouseEvent) => {
    if (event.target === dialog.current) onClose()
  }

  return (
    <dialog
      ref={dialog}
      className="modal agenda-channel-dialog"
      aria-labelledby={`${ids}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={onBackdrop}
    >
      <div className="modal-body agenda-channel-modal-body">
        <header className="new-task-header">
          <div className="new-task-breadcrumb">
            <span>Conclave</span>
            <span className="new-task-breadcrumb-separator" aria-hidden="true">›</span>
            <h2 id={`${ids}-heading`}>{t('Agenda.channelHubTitle')}</h2>
          </div>
          <div className="new-task-window-actions">
            <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
        </header>

        <div className="agenda-channel-hub">
          <section className="agenda-channel-hub-section">
            <h3 className="agenda-section-heading">{t('Agenda.builtinChannelsTitle')}</h3>
            {missingBuiltins && <p className="settings-status" role="status">{t('Agenda.restartCoreForBuiltin')}</p>}
            <div className="agenda-channel-hub-list">
              {BUILTIN_CHANNELS.map((entry) => {
                const registered = sourceList.find((s) => s.provider === entry.provider)
                const box = inboxes[inboxKey({ provider: entry.provider, instance: DEFAULT_INSTANCE })]
                const connected = Boolean(box?.active)
                return (
                  <div key={entry.provider} className="agenda-channel-hub-card">
                    <div className="agenda-channel-hub-text">
                      <div className="agenda-channel-hub-title">
                        <span>{registered?.name ?? entry.name}</span>
                        <span className="agenda-status-pill" data-connected={connected || undefined}>
                          {connected ? t('Agenda.connected') : t('Agenda.notConnected')}
                        </span>
                      </div>
                      <p className="muted">{t(entry.descKey)}</p>
                    </div>
                    <button
                      type="button"
                      className={connected ? 'button' : 'button primary'}
                      disabled={!registered}
                      onClick={() => onSelectChannel(entry.provider)}
                    >
                      {connected ? t('Agenda.openChannel') : t('Agenda.configureChannel')}
                    </button>
                  </div>
                )
              })}
            </div>
          </section>

          {pluginsSupported && (
            <section className="agenda-channel-hub-section">
              <h3 className="agenda-section-heading">{t('Agenda.extensionPluginsTitle')}</h3>
              <div className="agenda-channel-hub-card">
                <div className="agenda-channel-hub-text">
                  <p className="muted">{t('Agenda.extensionPluginsDesc')}</p>
                </div>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    onClose()
                    setSettingsOpen(true, 'plugins')
                  }}
                >
                  {t('Agenda.openPluginSettings')}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </dialog>
  )
}

function Column({ column, narrowed, onShowEarlier, top, action, children }: { column: BoardColumn; narrowed: boolean; onShowEarlier: () => void; top?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const hidden = column.total - column.tasks.length
  return (
    <section className="task-board-column" aria-label={STATUS_LABEL[column.status]} data-status={column.status}>
      <h3 className="task-board-column-title">
        <StatusIcon status={column.status} decorative />
        <span>{STATUS_LABEL[column.status]}</span>
        <span className="count">{column.total}</span>
        {action}
      </h3>
      {top}
      {column.total === 0 ? !top && <p className="task-board-column-empty">{narrowed ? t('DependencyPicker.noMatchingTasks') : t('TaskBoard.empty')}</p> : children}
      {hidden > 0 && (
        <button type="button" className="task-board-more" onClick={onShowEarlier}>
          {tr('TaskBoard.showEarlier', { hidden })}
        </button>
      )}
    </section>
  )
}

function ListGroup({ column, narrowed, onShowEarlier, children }: { column: BoardColumn; narrowed: boolean; onShowEarlier: () => void; children: ReactNode }) {
  if (column.total === 0 && narrowed) return null
  const hidden = column.total - column.tasks.length
  return (
    <section className="agenda-list-group" aria-label={STATUS_LABEL[column.status]} data-status={column.status}>
      <h3 className="task-board-column-title">
        <StatusIcon status={column.status} decorative />
        <span>{STATUS_LABEL[column.status]}</span>
        <span className="count">{column.total}</span>
      </h3>
      {column.total === 0 ? (
        <p className="task-board-column-empty">{t('TaskBoard.empty')}</p>
      ) : (
        <div className="agenda-list-items">{children}</div>
      )}
      {hidden > 0 && (
        <button type="button" className="task-board-more" onClick={onShowEarlier}>
          {tr('TaskBoard.showEarlier', { hidden })}
        </button>
      )}
    </section>
  )
}

function TaskCard({ task, template, tasks, now, fresh, renaming, menuOpen, onRenamed, onMenu }: {
  task: Task
  template: WorkbenchTemplate
  tasks: Readonly<Record<string, Task>>
  now: number
  fresh: boolean
  renaming: boolean
  menuOpen: boolean
  onRenamed: () => void
  onMenu: (at: MenuPoint) => void
}) {
  const turn = useChatTurn(task)
  const activity = useTaskActivity(task)
  const dependencies = task.dependsOn.map((id) => tasks[id]).filter((dependency) => dependency !== undefined)
  const action = cardAction(task, dependencies, turn)
  const planning = task.status === 'pending' && task.conversationId !== null
  const needsProject = template.defaultTarget === 'repo' && task.status === 'pending' && task.repos.length === 0
  const agent = task.agent ? agentLabel(task.agent) : 'Agent'
  return (
    <article
      className="task-card"
      data-task-id={task.id}
      data-menu-open={menuOpen || undefined}
      data-fresh={fresh || undefined}
      data-abandoned={task.status === 'abandoned' || undefined}
      onClick={(event) => {
        if (!renaming && !(event.target instanceof Element && event.target.closest('.task-card-action'))) selectTask(task.id)
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu(menuPoint(event))
      }}
    >
      {renaming ? (
        <TitleEditor title={task.title} label={t('NewTaskDialog.taskTitle')} onSave={(title) => saveTaskText(task.id, 'title', title)} onDone={onRenamed} />
      ) : (
        <button type="button" className="task-card-title" title={task.title}>
          {task.title}
          {dependencies.length > 0 && (
            <span className="visually-hidden">
              {t('TaskBoard.dependencies', { titles: dependencies.map((dependency) => dependency.title).join(getLocale() === 'en' ? ', ' : '、') })}
            </span>
          )}
        </button>
      )}
      <TaskCardFields fields={template.fields} task={task} />
      {(planning || task.source || waitingOn(task, tasks) > 0 || needsProject) && (
        <span className="task-card-tags">
          {task.source && <span className="task-tag mono">{`${task.source.name} · ${task.source.key}`}</span>}
          {needsProject && <span className="task-tag">{t('TaskBoard.needsProject')}</span>}
          {planning && <span className="task-tag task-tag-refining">{task.plan && !task.plan.approved ? t('TaskBoard.planSaved') : t('TaskBoard.planning')}</span>}
          {waitingOn(task, tasks) > 0 && <span className="task-tag">{t('TaskBoard.waitingForDependencies')}</span>}
        </span>
      )}
      <TaskAlerts task={task} />
      {activity && <TaskActivity activity={activity} />}
      <span className="task-card-meta">
        <span className="task-card-agent" title={agent}><AgentIcon agent={task.agent} /></span>
        {(task.repos.length > 0 || template.defaultTarget === 'repo') && <span className="task-card-project">{projectNames(task.repos.map((repo) => repo.path))}</span>}
        <span className="task-card-time">{timeAgo(task.updatedAt, now)}</span>
      </span>
      {action && (
        <span className="task-card-action">
          <button
            type="button"
            className="button"
            aria-disabled={action.reason !== null}
            data-tooltip={action.reason ? t('TaskBoard.cannotYet', { value1: action.label, value2: action.reason }) : undefined}
            onClick={() => {
              if (!action.reason) action.run()
            }}
          >
            {action.label}
          </button>
        </span>
      )}
    </article>
  )
}

function TaskCardFields({ fields, task }: { fields: readonly WorkbenchField[]; task: Task }) {
  const entries = fields.flatMap((field) => {
    const value = task.customFields && Object.hasOwn(task.customFields, field.key) ? task.customFields[field.key] : field.default
    if (!value?.trim()) return []
    const choice = field.type === 'select' ? field.options?.find((option) => option.value === value) : undefined
    const label = translatedText(field, getLocale()).label
    const display = choice ? translatedText(choice, getLocale()).label : value
    return [<div key={field.key}><dt>{label}</dt><dd title={display}>{display}</dd></div>]
  })
  return entries.length > 0 ? <dl className="task-card-fields">{entries}</dl> : null
}

function ProjectFilter({ tasks, value, onChange }: { tasks: readonly Task[]; value: string | null; onChange: (project: string | null) => void }) {
  const projects = useMemo(() => boardProjects(tasks), [tasks, getLocale()])
  if (projects.length < 2 && value === null) return null
  return (
    <ChatPicker
      label={t('TaskBoard.filterByProject')}
      value={value ?? ''}
      placeholder={t('TaskBoard.allProjects')}
      options={[{ value: '', label: t('TaskBoard.allProjects') }, ...projects.map((project) => ({ value: project, label: projectName(project), description: project }))]}
      size="large"
      placement="below"
      onChange={(project) => onChange(project || null)}
    />
  )
}

function AgentFilter({ tasks, value, onChange }: { tasks: readonly Task[]; value: AgentKind | null; onChange: (agent: AgentKind | null) => void }) {
  const used = AGENT_KINDS.filter((agent) => tasks.some((task) => task.agent === agent))
  if (used.length < 2 && value === null) return null
  return (
    <ChatPicker
      label={t('TaskBoard.filterByAgent')}
      value={value ?? ''}
      placeholder={t('TaskBoard.allAgents')}
      options={[{ value: '', label: t('TaskBoard.allAgents') }, ...used.map((agent) => ({ value: agent, label: agentLabel(agent), icon: <AgentIcon agent={agent} /> }))]}
      size="large"
      placement="below"
      onChange={(picked) => onChange(AGENT_KINDS.find((agent) => agent === picked) ?? null)}
    />
  )
}

function SortButton({ value, onChange }: { value: TaskSort; onChange: (sort: TaskSort) => void }) {
  return (
    <ChatPicker
      label={t('ConversationList.sortBy')}
      value={value}
      placeholder={SORT_LABEL[value]}
      options={TASK_SORTS.map((sort) => ({ value: sort, label: SORT_LABEL[sort] }))}
      size="large"
      placement="below"
      align="end"
      onChange={(picked) => {
        const sort = TASK_SORTS.find((each) => each === picked)
        if (sort) onChange(sort)
      }}
    />
  )
}
