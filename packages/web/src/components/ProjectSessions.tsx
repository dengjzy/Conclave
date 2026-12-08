import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { AgentKind, spaceProjects, type Conversation, type ExternalSession, type Node, type WorkspaceProject } from '@conclave/protocol'
import { activeSpaceSnapshot, openConversationDraft, perform, saveWorkbench, selectConversation, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { askConfirm } from '../confirm-dialog'
import { useExternalSessions } from '../external-sessions'
import { agentLabel, messageTime } from '../labels'
import { CopyButton } from './CopyButton'
import { SpaceFormDialog } from './SpaceFormDialog'
import { AgentIcon, FolderIcon, RefreshIcon, SearchIcon } from './icons'

const sessionStatus = {
  new: 'Nodes.sessionAvailable',
  imported: 'SessionImportSettings.statusImported',
  updated: 'SessionImportSettings.statusUpdated'
} as const

type FolderSort = 'recent' | 'count' | 'name'

function isTempFolder(cwd: string): boolean {
  return /\\temp(?:\\|$)/i.test(cwd)
    || /\/(?:scratch\/wt-[^/]*|\.gemini\/antigravity\/brain|\.conclave\/worktrees|tmp|var\/folders)(?:\/|$)/i.test(cwd.replaceAll('\\', '/'))
}

function isMissingFolder(entries: readonly ExternalSession[]): boolean {
  return entries.length > 0 && entries.every(entry => Boolean(entry.problem))
}

export function isTempOrMissingFolder(cwd: string, entries: readonly ExternalSession[]): boolean {
  return isTempFolder(cwd) || isMissingFolder(entries)
}

function sessionKey({ agent, sessionId }: Pick<ExternalSession, 'agent' | 'sessionId'>): string {
  return `${agent}:${sessionId}`
}

function isImportable(session: ExternalSession): boolean {
  return !session.problem && !session.conversationId
}

function rememberConversations(conversations: readonly Conversation[]): void {
  useCore.setState(s => ({ conversations: { ...s.conversations, ...Object.fromEntries(conversations.map(conversation => [conversation.id, conversation])) } }))
}

function folderAction(event: MouseEvent<HTMLButtonElement>, action: () => void): void {
  event.preventDefault()
  event.stopPropagation()
  action()
}

function SessionsByFolder({ nodeId }: { nodeId: string }) {
  const { space } = useActiveSpace()
  const rpc = useCore(s => s.rpc)
  const [sessions, setSessions] = useState<ExternalSession[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [operation, setOperation] = useState<'open' | 'import' | 'delete' | null>(null)
  const [pinning, setPinning] = useState(false)
  const [query, setQuery] = useState('')
  const [agent, setAgent] = useState<AgentKind>()
  const [hideImported, setHideImported] = useState(false)
  const [hideInvalid, setHideInvalid] = useState(false)
  const [sort, setSort] = useState<FolderSort>('recent')
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [importedCount, setImportedCount] = useState(0)
  const [deletion, setDeletion] = useState<{ deleted: number; failed: number } | null>(null)
  const deletedKeys = useRef(new Set<string>())
  const [preview, setPreview] = useState<ExternalSession>()
  const [scan, setScan] = useState(0)
  const busy = operation !== null
  const local = nodeId === 'local'
  const selectable = (session: ExternalSession) => local || isImportable(session)
  const scope = { spaceId: space.id, ...(nodeId === 'local' ? {} : { nodeId }) }
  useEffect(() => {
    if (!rpc) return
    let live = true
    setFailed(false)
    void rpc.call('sessionImports.list', scope).then(({ sessions }) => {
      if (!live) return
      const found = sessions.filter(session => !deletedKeys.current.has(sessionKey(session)))
      setSessions(found)
      const selectableKeys = new Set(found.filter(selectable).map(sessionKey))
      setSelectedKeys(keys => new Set([...keys].filter(key => selectableKeys.has(key))))
    }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [rpc, nodeId, space.id, scan])

  useEffect(() => {
    if (!importedCount) return
    const timer = setTimeout(() => setImportedCount(0), 5000)
    return () => clearTimeout(timer)
  }, [importedCount])

  const open = async (session: ExternalSession) => {
    setOperation('open')
    try {
      let id = session.conversationId
      const importedId = id
      if (importedId && session.status === 'updated' && !session.problem) {
        const synced = await perform(client => client.call('sessionImports.sync', { ...scope, conversationId: importedId }))
        if (!synced) return
      } else if (!id) {
        const result = await perform(client => client.call('sessionImports.import', { ...scope, sessions: [{ agent: session.agent, sessionId: session.sessionId }] }))
        const conversation = result?.conversations[0]
        if (!conversation) return
        id = conversation.id
        rememberConversations([conversation])
      }
      if (id && activeSpaceSnapshot().space.id === space.id) selectConversation(id, true)
    } finally { setOperation(null) }
  }

  const importBatch = async (entries: readonly ExternalSession[]) => {
    if (busy || !entries.length) return
    setOperation('import')
    setDeletion(null)
    setImportedCount(0)
    let count = 0
    try {
      await perform(async client => {
        for (let offset = 0; offset < entries.length; offset += 100) {
          const batch = entries.slice(offset, offset + 100).map(({ agent, sessionId }) => ({ agent, sessionId }))
          const { conversations } = await client.call('sessionImports.import', { ...scope, sessions: batch })
          rememberConversations(conversations)
          // Imported Lines don't have a live session ID. Core returns them in request order.
          const imported = new Map(batch.map((ref, index) => [sessionKey(ref), conversations[index]?.id]))
          setSessions(current => current?.map(session => {
            const conversationId = imported.get(sessionKey(session))
            return conversationId ? { ...session, conversationId, status: 'imported' } : session
          }) ?? null)
          setSelectedKeys(keys => new Set([...keys].filter(key => !imported.get(key))))
          count += conversations.length
        }
      })
      setImportedCount(count)
    } finally {
      setOperation(null)
      setScan(current => current + 1)
    }
  }

  const deleteSources = async (entries: readonly ExternalSession[], message: string) => {
    if (!local || !rpc || busy || !entries.length) return
    setOperation('delete')
    try {
      const confirmed = await askConfirm({
        title: t('ProjectSessions.deleteSourceTitle'), message,
        confirmLabel: t('ConfirmDialog.delete'), cancelLabel: t('ConfirmDialog.cancel'), danger: true
      })
      if (!confirmed || useCore.getState().rpc !== rpc || activeSpaceSnapshot().space.id !== space.id) return
      setDeletion(null)
      setImportedCount(0)
      const removed = new Set<string>()
      const failed = new Set<string>()
      for (const { agent, sessionId } of entries) {
        const key = sessionKey({ agent, sessionId })
        const result = useCore.getState().rpc === rpc
          ? await perform(client => client.call('sessionImports.delete', { agent, sessionId }))
          : null
        const status = result && 'status' in result ? result.status : undefined
        if (result?.ok && (status === undefined || status === 'deleted')) removed.add(key)
        else failed.add(key)
      }
      for (const key of removed) deletedKeys.current.add(key)
      const remaining = (current: ExternalSession[] | null) => current?.filter(session => !removed.has(sessionKey(session))) ?? null
      setSessions(remaining)
      setPreview(current => current && removed.has(sessionKey(current)) ? undefined : current)
      useExternalSessions.setState(({ sessions }) => ({ sessions: remaining(sessions) }))
      setSelectedKeys(keys => new Set([...keys, ...failed].filter(key => !removed.has(key))))
      setDeletion({ deleted: removed.size, failed: failed.size })
    } finally { setOperation(null) }
  }

  const togglePin = async (cwd: string) => {
    const { space: current } = activeSpaceSnapshot()
    if (pinning || current.id !== space.id) return
    const matches = (project: WorkspaceProject) => project.nodeId === nodeId && project.path === cwd
    const registered = spaceProjects(current)
    const projects = registered.some(matches) ? registered.filter(project => !matches(project)) : [...registered, { nodeId, path: cwd }]
    // The legacy field can hold only 20 local paths; the full registry lives in projects.
    const projectPaths = nodeId === 'local' ? projects.filter(project => project.nodeId === 'local').map(project => project.path).slice(0, 20) : current.projectPaths
    setPinning(true)
    try {
      await saveWorkbench(current.id, { projects, projectPaths })
    } finally { setPinning(false) }
  }

  const groups = new Map<string, ExternalSession[]>()
  const needle = query.trim().toLowerCase()
  const agents = [...new Set(sessions?.map(session => session.agent))]
  for (const session of [...(sessions ?? [])].sort((left, right) => right.updatedAt - left.updatedAt)) {
    const entries = groups.get(session.cwd)
    if (entries) entries.push(session)
    else groups.set(session.cwd, [session])
  }
  const folders = [...groups].flatMap(([cwd, entries]) => {
    if (hideInvalid && isTempOrMissingFolder(cwd, entries)) return []
    const visible = entries.filter(session => (!agent || session.agent === agent)
      && (!hideImported || session.status !== 'imported')
      && (!needle || [session.cwd, session.title, session.firstPrompt].some(text => text.toLowerCase().includes(needle))))
    const first = visible[0]
    if (!first) return []
    return [{ cwd, visible, recent: first.updatedAt, importable: entries.filter(isImportable), allMissing: isMissingFolder(entries) }]
  }).sort((a, b) => (sort === 'recent' ? b.recent - a.recent : sort === 'count' ? b.visible.length - a.visible.length : 0)
    || a.cwd.localeCompare(b.cwd, 'en') || (a.cwd < b.cwd ? -1 : Number(a.cwd > b.cwd)))
  const visibleSelectable = folders.flatMap(folder => folder.visible.filter(selectable))
  const selected = (sessions ?? []).filter(session => selectable(session) && selectedKeys.has(sessionKey(session)))
  const selectedImportable = selected.filter(isImportable)
  const visibleKeys = new Set(visibleSelectable.map(sessionKey))
  const hiddenSelected = selected.filter(session => !visibleKeys.has(sessionKey(session))).length
  const hiddenNotice = hiddenSelected ? t('SessionImportSettings.hiddenSelected', { count: hiddenSelected }) : ''
  const projects = spaceProjects(space)

  return (
    <div className="project-session-content">
      <div className="project-session-toolbar">
        <label className="project-session-search">
          <SearchIcon />
          <input className="input" type="search" aria-label={t('SessionImportSettings.search')} placeholder={t('SessionImportSettings.search')} value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <select className="input" aria-label={t('Nodes.sessionAgent')} value={agent ?? ''}
          onChange={event => setAgent(AgentKind.safeParse(event.target.value).data)}>
          <option value="">{t('Nodes.sessionAgent')}</option>
          {agents.map(agent => <option key={agent} value={agent}>{agentLabel(agent)}</option>)}
        </select>
        <select className="input" aria-label={t('ProjectSessions.sortLabel')} value={sort} onChange={event => {
          const value = event.target.value
          if (value === 'recent' || value === 'count' || value === 'name') setSort(value)
        }}>
          <option value="recent">{t('ProjectSessions.sortRecent')}</option>
          <option value="count">{t('ProjectSessions.sortCount')}</option>
          <option value="name">{t('ProjectSessions.sortName')}</option>
        </select>
        <label className="project-session-hide"><input type="checkbox" checked={hideImported} onChange={event => setHideImported(event.target.checked)} />{t('Nodes.hideImported')}</label>
        <label className="project-session-hide"><input type="checkbox" aria-label={t('ProjectSessions.hideInvalid')} checked={hideInvalid} onChange={event => setHideInvalid(event.target.checked)} />{t('ProjectSessions.hideInvalid')}</label>
        <button type="button" className="button" disabled={busy} onClick={() => { deletedKeys.current.clear(); setDeletion(null); setSessions(null); setScan(current => current + 1) }}><RefreshIcon />{t('SessionImportSettings.rescan')}</button>
      </div>
      {(visibleSelectable.length > 0 || selected.length > 0) && <div className="project-session-batch-bar">
        <button type="button" className="button" data-testid="project-sessions-select-all"
          disabled={busy || visibleSelectable.every(session => selectedKeys.has(sessionKey(session)))}
          onClick={() => setSelectedKeys(keys => new Set([...keys, ...visibleSelectable.map(sessionKey)]))}>
          {t('ProjectSessions.selectAll', { count: visibleSelectable.length })}
        </button>
        {selected.length > 0 && <>
          <button type="button" className="button ghost" disabled={busy} onClick={() => setSelectedKeys(new Set())}>{t('ProjectSessions.clearSelection')}</button>
          <span>{t('ProjectSessions.selectedCount', { count: selected.length })}{local && hiddenNotice && ` · ${hiddenNotice}`}</span>
          {selectedImportable.length > 0 && <button type="button" className="button primary" data-testid="project-sessions-import-selected" disabled={busy} onClick={() => void importBatch(selectedImportable)}>
            {t('ProjectSessions.importSelected', { count: selectedImportable.length })}
          </button>}
          {local && <button type="button" className="button danger ghost" data-testid="project-sessions-delete-selected" disabled={busy}
            onClick={() => void deleteSources(selected, [t('SessionImportSettings.deleteBatchConfirm', { count: selected.length }), hiddenNotice].filter(Boolean).join('\n'))}>
            {t('SessionImportSettings.deleteSelected', { count: selected.length })}
          </button>}
        </>}
      </div>}
      <div className="project-session-notice" role="status">
        {operation === 'import' ? t('ProjectSessions.importing') : deletion
          ? [deletion.deleted > 0 && t('ProjectSessions.deletedNotice', { count: deletion.deleted }),
            deletion.failed > 0 && t('ProjectSessions.deleteFailedNotice', { count: deletion.failed })].filter(Boolean).join(' ')
          : importedCount > 0 ? t('ProjectSessions.importedNotice', { count: importedCount }) : null}
      </div>
      <div className="project-session-list">
        {failed ? <p className="muted" role="status">{t('Nodes.projectSessionsUnavailable')}</p>
          : sessions === null ? <p className="muted">{t('SessionImportSettings.scanning')}</p>
            : !folders.length && <p className="muted">{t(sessions.length ? 'SessionImportSettings.noneMatch' : 'SessionImportSettings.none')}</p>}
        {folders.map(({ cwd, visible, importable, allMissing }, index) => {
          const pinned = projects.some(project => project.nodeId === nodeId && project.path === cwd)
          return (
            <details key={cwd} className="project-session-folder" data-testid="project-session-folder" open={index === 0 || Boolean(needle)}>
              <summary>
                <span className="project-session-folder-path"><FolderIcon /><strong className="mono" title={cwd}>{cwd}</strong></span>
                <span className="project-session-folder-actions">
                  {isTempFolder(cwd) && <span className="node-badge">{t('ProjectSessions.tempFolder')}</span>}
                  {!allMissing && <>
                    {importable.length > 0 && <button type="button" className="button" data-testid="project-folder-import-all" disabled={busy}
                      onClick={event => folderAction(event, () => void importBatch(importable))}>{t('ProjectSessions.importFolder', { count: importable.length })}</button>}
                    <button type="button" className="button ghost" data-testid="project-folder-pin" aria-pressed={pinned} disabled={pinning}
                      onClick={event => folderAction(event, () => void togglePin(cwd))}>{t(pinned ? 'ProjectSessions.pinnedProject' : 'ProjectSessions.pinProject')}</button>
                    <button type="button" className="button ghost" data-testid="project-folder-new-line"
                      onClick={event => folderAction(event, () => openConversationDraft([cwd], null, nodeId))}>{t('ProjectSessions.newLineInFolder')}</button>
                  </>}
                  {local && <button type="button" className="button danger ghost" data-testid="project-folder-delete-visible" disabled={busy}
                    onClick={event => folderAction(event, () => void deleteSources(visible, t('ProjectSessions.deleteVisibleConfirm', { count: visible.length, folder: cwd })))}>
                    {t('ProjectSessions.deleteVisible', { count: visible.length })}
                  </button>}
                  <small>{t('SessionImportSettings.sessionCount', { count: visible.length })}</small>
                </span>
              </summary>
              {visible.map(session => (
                <div key={sessionKey(session)} className="project-session-row" data-status={session.status}>
                  {selectable(session) ? <input type="checkbox" className="project-session-check" disabled={busy}
                    aria-label={t('SessionImportSettings.select', { value1: session.title || session.sessionId })} checked={selectedKeys.has(sessionKey(session))}
                    onChange={event => {
                      const checked = event.target.checked
                      setSelectedKeys(keys => {
                        const next = new Set(keys)
                        if (checked) next.add(sessionKey(session))
                        else next.delete(sessionKey(session))
                        return next
                      })
                    }} /> : <span aria-hidden="true" />}
                  <span className="project-session-agent" title={agentLabel(session.agent)}><AgentIcon agent={session.agent} /><span>{agentLabel(session.agent)}</span></span>
                  <strong className="project-session-title">{session.title || session.sessionId}</strong>
                  <time dateTime={new Date(session.updatedAt).toISOString()} title={t('Nodes.lastWritten')}>{messageTime(session.updatedAt)}</time>
                  <span className="node-badge" data-state={session.problem ? 'missing' : session.status}>{t(session.problem ? 'SessionImportSettings.missingFolder' : sessionStatus[session.status])}</span>
                  <div className="project-session-actions">
                    {session.problem && <button type="button" className="button" data-testid="project-session-preview" onClick={() => setPreview(session)}>{t('Nodes.sessionPreview')}</button>}
                    {(!session.problem || session.conversationId) && <button type="button" className="button" data-testid="project-session-open" disabled={busy} onClick={() => void open(session)}>
                      {t(!session.conversationId ? 'Nodes.importAndOpen' : session.status === 'updated' && !session.problem ? 'Nodes.syncAndOpen' : 'SessionImportSettings.open')}
                    </button>}
                    {local && <button type="button" className="button danger ghost" data-testid="project-session-delete" disabled={busy}
                      onClick={() => void deleteSources([session], t('SessionImportSettings.deleteConfirm', { title: session.title || session.sessionId }))}>
                      {t('SessionImportSettings.delete')}
                    </button>}
                  </div>
                </div>
              ))}
            </details>
          )
        })}
      </div>
      {!!folders.length && <footer>{t('SessionImportSettings.summary', { folders: folders.length, count: folders.reduce((total, folder) => total + folder.visible.length, 0) })}</footer>}
      {preview && <SpaceFormDialog title={preview.title || preview.sessionId} close={() => setPreview(undefined)}>
        <div className="project-session-preview">
          <p className="muted">{t('SessionImportSettings.missingFolder')} · <span className="mono">{preview.cwd}</span></p>
          <p>{preview.firstPrompt}</p>
        </div>
        <footer><CopyButton label={t('Nodes.copySessionSummary')} text={[preview.title, preview.cwd, preview.firstPrompt].join('\n\n')} /></footer>
      </SpaceFormDialog>}
    </div>
  )
}

export function ProjectSessions({ node }: { node: Node }) {
  const { space } = useActiveSpace()
  return (
    <section className="project-sessions" aria-label={t('Nodes.projectSessions')} data-testid="project-sessions">
      {node.transport.kind === 'core' && node.status !== 'online'
        ? <p className="muted project-session-offline">{t('Nodes.offlineHistory')}</p>
        : <SessionsByFolder key={`${space.id}:${node.id}`} nodeId={node.id} />}
    </section>
  )
}
