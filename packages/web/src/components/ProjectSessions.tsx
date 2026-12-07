import { useEffect, useState } from 'react'
import { AgentKind, type ExternalSession, type Node } from '@conclave/protocol'
import { activeSpaceSnapshot, perform, selectConversation, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel, messageTime } from '../labels'
import { CopyButton } from './CopyButton'
import { SpaceFormDialog } from './SpaceFormDialog'
import { AgentIcon, FolderIcon, RefreshIcon, SearchIcon } from './icons'

const sessionStatus = {
  new: 'Nodes.sessionAvailable',
  imported: 'SessionImportSettings.statusImported',
  updated: 'SessionImportSettings.statusUpdated'
} as const

function SessionsByFolder({ nodeId }: { nodeId: string }) {
  const { space } = useActiveSpace()
  const rpc = useCore(s => s.rpc)
  const [sessions, setSessions] = useState<ExternalSession[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [agent, setAgent] = useState<AgentKind>()
  const [hideImported, setHideImported] = useState(false)
  const [preview, setPreview] = useState<ExternalSession>()
  const [scan, setScan] = useState(0)
  const scope = { spaceId: space.id, ...(nodeId === 'local' ? {} : { nodeId }) }
  useEffect(() => {
    if (!rpc) return
    let live = true
    setFailed(false)
    void rpc.call('sessionImports.list', scope).then(({ sessions }) => {
      if (live) setSessions(sessions)
    }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [rpc, nodeId, space.id, scan])

  const open = async (session: ExternalSession) => {
    setBusy(true)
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
        useCore.setState(s => ({ conversations: { ...s.conversations, [conversation.id]: conversation } }))
      }
      if (id && activeSpaceSnapshot().space.id === space.id) selectConversation(id, true)
    } finally { setBusy(false) }
  }

  const groups = new Map<string, ExternalSession[]>()
  const needle = query.trim().toLowerCase()
  const agents = [...new Set(sessions?.map(session => session.agent))]
  for (const session of [...(sessions ?? [])].sort((left, right) => right.updatedAt - left.updatedAt)) {
    if (agent && session.agent !== agent) continue
    if (hideImported && session.status === 'imported') continue
    if (needle && ![session.cwd, session.title, session.firstPrompt].some(text => text.toLowerCase().includes(needle))) continue
    const entries = groups.get(session.cwd)
    if (entries) entries.push(session)
    else groups.set(session.cwd, [session])
  }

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
        <label className="project-session-hide"><input type="checkbox" checked={hideImported} onChange={event => setHideImported(event.target.checked)} />{t('Nodes.hideImported')}</label>
        <button type="button" className="button" onClick={() => { setSessions(null); setScan(current => current + 1) }}><RefreshIcon />{t('SessionImportSettings.rescan')}</button>
      </div>
      <div className="project-session-list">
        {failed ? <p className="muted" role="status">{t('Nodes.projectSessionsUnavailable')}</p>
          : sessions === null ? <p className="muted">{t('SessionImportSettings.scanning')}</p>
            : !groups.size && <p className="muted">{t(sessions.length ? 'SessionImportSettings.noneMatch' : 'SessionImportSettings.none')}</p>}
        {[...groups].map(([cwd, entries], index) => (
          <details key={cwd} className="project-session-folder" data-testid="project-session-folder" open={index === 0 || Boolean(needle)}>
            <summary><span><FolderIcon /><strong className="mono" title={cwd}>{cwd}</strong></span><small>{t('SessionImportSettings.sessionCount', { count: entries.length })}</small></summary>
            {entries.map(session => (
              <div key={`${session.agent}:${session.sessionId}`} className="project-session-row" data-status={session.status}>
                <span className="project-session-agent" title={agentLabel(session.agent)}><AgentIcon agent={session.agent} /><span>{agentLabel(session.agent)}</span></span>
                <strong className="project-session-title">{session.title || session.sessionId}</strong>
                <time dateTime={new Date(session.updatedAt).toISOString()} title={t('Nodes.lastWritten')}>{messageTime(session.updatedAt)}</time>
                <span className="node-badge" data-state={session.problem ? 'missing' : session.status}>{t(session.problem ? 'SessionImportSettings.missingFolder' : sessionStatus[session.status])}</span>
                <div className="project-session-actions">
                  {session.problem && <button type="button" className="button" data-testid="project-session-preview" onClick={() => setPreview(session)}>{t('Nodes.sessionPreview')}</button>}
                  {(!session.problem || session.conversationId) && <button type="button" className="button" data-testid="project-session-open" disabled={busy} onClick={() => void open(session)}>
                    {t(!session.conversationId ? 'Nodes.importAndOpen' : session.status === 'updated' && !session.problem ? 'Nodes.syncAndOpen' : 'SessionImportSettings.open')}
                  </button>}
                </div>
              </div>
            ))}
          </details>
        ))}
      </div>
      {!!groups.size && <footer>{t('SessionImportSettings.summary', { folders: groups.size, count: [...groups.values()].reduce((total, entries) => total + entries.length, 0) })}</footer>}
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
