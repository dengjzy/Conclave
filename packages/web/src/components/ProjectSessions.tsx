import { useEffect, useState } from 'react'
import type { ExternalSession } from '@conclave/protocol'
import { activeSpaceSnapshot, perform, selectConversation, showProjectSessions, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { localNodeLabel, useCoreNodes } from '../workspace-nodes'
import { AgentIcon, RefreshIcon } from './icons'

function SessionsByFolder({ nodeId }: { nodeId: string }) {
  const { space } = useActiveSpace()
  const rpc = useCore(s => s.rpc)
  const [sessions, setSessions] = useState<ExternalSession[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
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
      if (id && activeSpaceSnapshot().space.id === space.id) selectConversation(id)
    } finally { setBusy(false) }
  }

  const groups = new Map<string, ExternalSession[]>()
  const needle = query.trim().toLowerCase()
  for (const session of sessions ?? []) {
    if (needle && ![session.cwd, session.title, session.firstPrompt].some(text => text.toLowerCase().includes(needle))) continue
    const entries = groups.get(session.cwd)
    if (entries) entries.push(session)
    else groups.set(session.cwd, [session])
  }

  return (
    <>
      <div className="session-import-toolbar">
        <input className="input session-import-search" type="search" aria-label={t('SessionImportSettings.search')} placeholder={t('SessionImportSettings.search')} value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" className="icon-button" aria-label={t('SessionImportSettings.rescan')} onClick={() => { setSessions(null); setScan(current => current + 1) }}><RefreshIcon /></button>
      </div>
      {failed ? <p className="muted" role="status">{t('Nodes.projectSessionsUnavailable')}</p>
        : sessions === null ? <p className="muted">{t('SessionImportSettings.scanning')}</p>
          : !groups.size && <p className="muted">{t(sessions.length ? 'SessionImportSettings.noneMatch' : 'SessionImportSettings.none')}</p>}
      {[...groups].map(([cwd, entries]) => (
        <details key={cwd} className="project-session-folder" data-testid="project-session-folder" open>
          <summary><span className="mono" title={cwd}>{cwd}</span><span className="muted">{t('SessionImportSettings.sessionCount', { count: entries.length })}</span></summary>
          {entries.map(session => (
            <div key={`${session.agent}:${session.sessionId}`} className="project-session-row">
              <span className="session-import-agent" title={agentLabel(session.agent)}><AgentIcon agent={session.agent} /></span>
              <span className="session-import-title" title={session.title || session.sessionId}>{session.title || session.sessionId}</span>
              {session.problem && <span className="muted">{t('SessionImportSettings.missingFolder')}</span>}
              {(!session.problem || session.conversationId) && <button type="button" className="button ghost" data-testid="project-session-open" disabled={busy} onClick={() => void open(session)}>
                {t(!session.conversationId ? 'Nodes.importAndOpen' : session.status === 'updated' && !session.problem ? 'Nodes.syncAndOpen' : 'SessionImportSettings.open')}
              </button>}
            </div>
          ))}
        </details>
      ))}
    </>
  )
}

export function ProjectSessions({ nodeId }: { nodeId: string }) {
  const { space } = useActiveSpace()
  const nodes = useCoreNodes(false)
  const target = nodes.find(node => node.id === nodeId)
  const selected = target?.id ?? 'local'
  return (
    <section className="project-sessions" aria-label={t('Nodes.projectSessions')} data-testid="project-sessions">
      {nodes.length > 0 && <select className="input node-picker" aria-label={t('Nodes.target')} data-testid="project-session-node" value={selected} onChange={event => showProjectSessions(event.target.value)}>
        <option value="local">{localNodeLabel()}</option>
        {nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}
      </select>}
      {target && target.status !== 'online' ? <p className="muted">{t('Nodes.offlineHistory')}</p> : <SessionsByFolder key={`${space.id}:${selected}`} nodeId={selected} />}
    </section>
  )
}
