import { useEffect, useMemo, useRef, useState } from 'react'
import type { Conversation, ProjectHead, RpcConnection } from '@conclave/protocol'
import { openConversationDraft, selectConversation, useActiveSpace, useCore } from '../core-store'
import { conversationHistory, lineNodeLabel, lineStatus, sortHistory } from '../conversation-history'
import { conversationState } from '../conversation-state'
import { mapBranches, openMergeDraft, type BranchReads } from '../line-branch-map'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { filterConversationsForSpace } from '../workbench-filter'
import { AgentIcon, PlusIcon } from './icons'
import { useFocusCount } from './Inspector'
import { projectName } from './ProjectPicker'
import './line-branch-map.css'

function useBranchReads(lines: readonly Conversation[]): BranchReads {
  const rpc = useCore(s => s.rpc)
  const gitRevision = useCore(s => s.gitRevision)
  const focus = useFocusCount()
  const cache = useRef(new Map<string, { rpc: RpcConnection; version: string; heads: ProjectHead[] | null }>())
  const [reads, setReads] = useState<BranchReads>(() => new Map())
  useEffect(() => {
    if (!rpc) { setReads(new Map()); return }
    let current = true
    const projects = lines.filter(line => line.projectPaths.length > 0 && !line.nodeOffline)
    const refresh = async () => {
      const next = new Map<string, ProjectHead[] | null>()
      // Limit concurrent Git reads even when a space has a long history.
      for (let start = 0; start < projects.length && current; start += 6) {
        await Promise.all(projects.slice(start, start + 6).map(async ({ id, updatedAt, projectPaths }) => {
          const version = JSON.stringify([gitRevision, focus, updatedAt, projectPaths])
          const previous = cache.current.get(id)
          const heads = previous?.rpc === rpc && previous.version === version && previous.heads !== null ? previous.heads
            : rpc.features.includes('conversation-branches') ? await rpc.call('conversations.branches', { id, includeRepository: true }).catch(() => null) : null
          if (!current) return
          cache.current.set(id, { rpc, version, heads })
          next.set(id, heads)
        }))
      }
      if (current) setReads(next)
    }
    void refresh()
    return () => { current = false }
  }, [rpc, gitRevision, focus, lines])
  return reads
}

function MapLine({ conversation, nodeLabel, merge }: { conversation: Conversation; nodeLabel: string; merge?: () => void }) {
  const unseen = useCore(s => Boolean(s.unseen[conversation.id]))
  const status = lineStatus(conversation, unseen, Date.now())
  const state = conversationState(conversation)
  const agent = agentLabel(conversation.agent)
  return <li className="line-map-row">
    <div className="line-map-line">
      <strong title={conversation.title}>{conversation.title}</strong>
      <div className="line-map-meta">
        <span className="line-map-status" data-status={status}><i aria-hidden="true" />{status === 'idle' ? state.label : t(`LineList.${status}`)}</span>
        <span className="line-map-agent"><AgentIcon agent={conversation.agent} />{agent}</span>
        <span className="node-badge">{nodeLabel}</span>
      </div>
    </div>
    <div className="line-map-actions">
      <button type="button" className="button ghost" onClick={() => selectConversation(conversation.id)}>{t('SessionImportSettings.open')}</button>
      {merge && <button type="button" className="button ghost" onClick={merge}>{t('LineMap.mergeDraft')}</button>}
    </div>
  </li>
}

export function LineBranchMap() {
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const nodes = useCore(s => s.nodes)
  const lines = useMemo(() => sortHistory(conversationHistory(filterConversationsForSpace(conversations, space.id)), 'recent')
    .map(entry => entry.value).filter(line => line.archivedAt == null), [conversations, space.id])
  const reads = useBranchReads(lines)
  const { branches, offMain, unavailable, loading } = mapBranches(lines, reads)
  const rows = (lines: Conversation[]) => lines.map(conversation => <MapLine key={conversation.id} conversation={conversation}
    nodeLabel={lineNodeLabel(conversation.nodeId ?? 'local', nodes)} />)
  return <section className="line-map" aria-label={t('LineShell.map')}>
    <div className="line-map-inner">
      <header className="line-map-header">
        <h1>{t('LineShell.map')}</h1>
        <button type="button" className="button" onClick={() => openConversationDraft()}><PlusIcon />{t('LineMap.newLine')}</button>
      </header>
      {branches.length > 0 && <div className="line-map-trunk">
        <span className="line-map-main mono">main</span>
        <div className="line-map-branches">
          {branches.map(group => <section key={group.key} className="line-map-branch" aria-label={group.branch}>
            <h2><span className="mono" title={group.branch}>{group.branch}</span>{group.detached && <small>{t('BranchStatus.detached')}</small>}
              <small title={group.repository}>{projectName(group.repository)}</small></h2>
            <ul>{group.lines.map(({ conversation, head }) => <MapLine key={conversation.id} conversation={conversation}
              nodeLabel={lineNodeLabel(group.nodeId, nodes)} merge={group.branch !== 'main' && !group.detached && !conversation.workspaceReadOnly
                ? () => openMergeDraft(conversation, head.branch, head.path) : undefined} />)}</ul>
          </section>)}
        </div>
      </div>}
      {loading && <p className="muted" role="status">{t('LineMap.loading')}</p>}
      {unavailable.length > 0 && <section className="line-map-off-main">
        <h2>{t('LineMap.unavailable')}</h2><ul>{rows(unavailable)}</ul>
      </section>}
      {offMain.length > 0 && <section className="line-map-off-main">
        <h2>{t('LineMap.offMain')}</h2><ul>{rows(offMain)}</ul>
      </section>}
      {lines.length === 0 && <p className="muted">{t('ConversationHistory.empty')}</p>}
    </div>
  </section>
}
