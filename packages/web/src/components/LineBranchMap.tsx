import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { checkGitOperation, type Conversation, type GitAction, type GitCommit, type GitStatus, type ProjectHead, type RpcConnection } from '@conclave/protocol'
import { openConversationDraft, selectConversation, useActiveSpace, useCore } from '../core-store'
import { lineNodeLabel } from '../conversation-history'
import { gitGraph, type GraphRow } from '../git-graph'
import { commitRefs, shortRef, type CommitRef } from '../git-refs'
import { getLocale, t } from '../i18n'
import { attachLinesToGraph, mapRepositories, primaryMapLines, type BranchReads, type GraphLineEntry, type GraphRepository } from '../line-branch-map'
import { lineDisplayStatus } from '../line-status'
import { agentLabel } from '../labels'
import { peerChildrenOf } from '../peer-child-lines'
import { CopyButton } from './CopyButton'
import { GitRefLabel, GitRefName } from './GitRefLabel'
import { FileDiffView, FileList, useFocusCount } from './Inspector'
import { LineStatusMark } from './LineStatusMark'
import { projectName } from './ProjectPicker'
import { AgentIcon, RefreshIcon } from './icons'
import './line-branch-map.css'

const EMPTY_READS: BranchReads = new Map()

function useBranchReads(lines: readonly Conversation[], revision: string, rpc: RpcConnection | null): BranchReads {
  const cache = useRef(new Map<string, { rpc: RpcConnection; version: string; heads: ProjectHead[] }>())
  const [reads, setReads] = useState<{ rpc: RpcConnection; heads: BranchReads } | null>(null)
  useEffect(() => {
    if (!rpc) return
    let current = true
    const projects = lines.filter(line => line.projectPaths.length > 0 && !line.nodeOffline)
    const refresh = async () => {
      const next = new Map<string, ProjectHead[] | null>()
      // Limit concurrent Git reads even when a space has a long history.
      for (let start = 0; start < projects.length && current; start += 6) {
        await Promise.all(projects.slice(start, start + 6).map(async ({ id, nodeId, updatedAt, projectPaths }) => {
          const version = JSON.stringify([revision, nodeId, updatedAt, projectPaths])
          const previous = cache.current.get(id)
          const heads = previous?.rpc === rpc && previous.version === version ? previous.heads
            : rpc.features.includes('conversation-branches') ? await rpc.call('conversations.branches', { id, includeRepository: true }).catch(() => null) : null
          if (!current) return
          if (heads) cache.current.set(id, { rpc, version, heads })
          else cache.current.delete(id)
          next.set(id, heads)
        }))
      }
      if (current) setReads({ rpc, heads: next })
    }
    void refresh()
    return () => { current = false }
  }, [rpc, revision, lines])
  return reads?.rpc === rpc ? reads.heads : EMPTY_READS
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type ReadResult<T> = { rpc: RpcConnection; key: string; data?: T; error?: string; pending: boolean }

function useGraphRead<T>(rpc: RpcConnection | null, key: string | null, read: (rpc: RpcConnection) => Promise<T>) {
  const [result, setResult] = useState<ReadResult<T> | null>(null)
  const request = useRef(0)
  const load = async (connection: RpcConnection, key: string, fetch: () => Promise<T>, previous?: T) => {
    const sequence = ++request.current
    setResult({ rpc: connection, key, data: previous, pending: true })
    try {
      const data = await fetch()
      if (request.current === sequence) setResult({ rpc: connection, key, data, pending: false })
    } catch (error) {
      if (request.current === sequence) setResult({ rpc: connection, key, data: previous, pending: false, error: errorText(error) })
    }
  }
  useEffect(() => {
    if (rpc && key !== null) void load(rpc, key, () => read(rpc))
    return () => { request.current++ }
  }, [rpc, key])
  const active = result?.rpc === rpc && result.key === key ? result : null
  return {
    ...active,
    pending: active?.pending ?? (rpc !== null && key !== null),
    append: (next: (rpc: RpcConnection, data: T) => Promise<T>) => {
      const data = active?.data
      if (rpc && key !== null && data !== undefined && !active?.pending) void load(rpc, key, () => next(rpc, data), data)
    }
  }
}

function LineIdentity({ conversation, childCount = 0 }: { conversation: Conversation; childCount?: number }) {
  const unseen = useCore(s => Boolean(s.unseen[conversation.id]))
  return <>
    <LineStatusMark status={lineDisplayStatus(conversation, unseen)} />
    <span className="line-map-agent" role="img" aria-label={agentLabel(conversation.agent)} title={agentLabel(conversation.agent)}><AgentIcon agent={conversation.agent} /></span>
    <span className="line-map-ellipsis" title={conversation.title}>{conversation.title}</span>
    {childCount > 0 && <small className="line-map-child-count">{t('LineMap.childCount', { count: childCount })}</small>}
  </>
}

function LinePills({ lines }: { lines: readonly GraphLineEntry[] }) {
  if (!lines.length) return null
  return <span className="line-map-pills">{lines.map(({ conversation, childCount }) => <button type="button"
    className="line-map-pill" key={conversation.id} data-testid="graph-line-pill" onClick={event => {
      event.stopPropagation()
      selectConversation(conversation.id)
    }}><LineIdentity conversation={conversation} childCount={childCount} /></button>)}</span>
}

function LineLinks({ lines }: { lines: readonly { conversation: Conversation; childCount?: number; nodeLabel?: string; branch?: string }[] }) {
  return <ul className="line-map-links">{lines.map(({ conversation, childCount, nodeLabel, branch }) => <li key={conversation.id}>
    <div className="line-map-link-body"><LineIdentity conversation={conversation} childCount={childCount} /></div>
    {branch && <span className="mono muted line-map-ellipsis" title={branch}>{branch}</span>}
    {nodeLabel && <span className="node-badge">{nodeLabel}</span>}
    <button type="button" className="button ghost" onClick={() => selectConversation(conversation.id)}>{t('SessionImportSettings.open')}</button>
  </li>)}</ul>
}

function GraphLane({ row }: { row?: GraphRow }) {
  const width = row?.width ?? 16
  return <span className="line-map-lanes" style={{ width }}><svg className="git-graph" viewBox={`0 0 ${width} 32`} preserveAspectRatio="none" aria-hidden="true">
    {row ? row.paths.map((path, i) => <path key={i} d={path.d} data-color={path.color} />) : <path className="line-map-dashed" d="M8 20V32" />}
    <circle cx={8 + (row?.lane ?? 0) * 12} cy="16" r={row ? 3 : 4} data-color={row?.color} />
  </svg></span>
}

function GraphCommitRow({ lane, label, refs, lines, commit, selected, pick }: {
  lane?: GraphRow; label: string; refs: readonly CommitRef[]; lines: readonly GraphLineEntry[]; commit?: GitCommit; selected: boolean; pick: () => void
}) {
  return <div className="line-map-commit" data-testid={commit ? 'graph-commit-row' : 'graph-uncommitted-row'}
    data-selected={selected || undefined} onClick={pick}>
    <GraphLane row={lane} />
    <div className="line-map-commit-content">
      <GitRefLabel refs={refs} />
      <button type="button" className="line-map-subject line-map-ellipsis" aria-pressed={selected} title={label}>{label}</button>
      <LinePills lines={lines} />
    </div>
    {commit && <div className="line-map-commit-meta">
      <span className="mono" title={commit.sha}>{commit.sha.slice(0, 7)}</span>
      <span className="line-map-ellipsis" title={commit.author}>{commit.author}</span>
      <time dateTime={commit.date}>{new Date(commit.date).toLocaleDateString(getLocale())}</time>
    </div>}
  </div>
}

function AssociatedLines({ lines, repo, uncommitted, switchBranch }: {
  lines: readonly GraphLineEntry[]; repo: GraphRepository; uncommitted?: boolean; switchBranch?: { ref: string; run: () => void }
}) {
  return <section className="line-map-associated">
    <h2>{t('LineMap.associatedLines')}</h2>
    {lines.length > 0 ? <LineLinks lines={lines} /> : <>
      <p className="muted">{t('LineMap.noAssociatedLines')}</p>
      <div className="line-map-actions">
        <button type="button" className="button" title={repo.repository} onClick={() => openConversationDraft([repo.repository], null, repo.nodeId)}>
          {t(uncommitted ? 'LineMap.newInRepo' : 'LineMap.newOnBranch')}
        </button>
        {switchBranch && <button type="button" className="button ghost" title={shortRef(switchBranch.ref)} onClick={switchBranch.run}>{t('LineMap.switchBranch')}</button>}
      </div>
    </>}
  </section>
}

function CommitDetails({ rpc, repo, readKey, commit, lines, showRemote, switchBranch }: {
  rpc: RpcConnection; repo: GraphRepository; readKey: string; commit: GitCommit; lines: readonly GraphLineEntry[]; showRemote: boolean
  switchBranch?: { ref: string; run: () => void }
}) {
  const [file, setSelectedFile] = useState<string | null>(null)
  const target = repo.anchor
  const sha = commit.sha
  const detail = useGraphRead(rpc, readKey, rpc => rpc.call('git.detail', { ...target, sha }))
  const containing = useGraphRead(rpc, rpc.features.includes('git-commit-branches') ? readKey : null,
    rpc => rpc.call('git.containing', { ...target, sha }))
  const branches = containing.data?.filter(branch => showRemote || !branch.remote)
  const details = detail.data
  const parent = details?.parent ?? null
  return <>
    <div className="git-detail-meta">
      <CopyButton text={sha} label={t('GitInspector.copyFullSha')}><span className="mono">{sha.slice(0, 7)}</span></CopyButton>
      <span>{commit.author}</span><time dateTime={commit.date}>{new Date(commit.date).toLocaleString(getLocale())}</time>
    </div>
    {detail.error && <p className="git-message" role="alert">{detail.error}</p>}
    {detail.pending && <p className="git-message muted" role="status">{t('GitInspector.loadingCommit')}</p>}
    <pre className="git-commit-message">{details?.message ?? commit.subject}</pre>
    {branches && <div className="git-commit-branches">{branches.length === 0 ? <span className="muted">{t('GitInspector.notOnAnyBranch')}</span>
      : branches.map(({ name, remote }) => <GitRefName key={`${remote}:${name}`} item={{ name, kind: remote ? 'remote' : 'local', current: false }} />)}</div>}
    <AssociatedLines lines={lines} repo={repo} switchBranch={switchBranch} />
    {details && <section className="line-map-files">
      <h2>{t('LineMap.changedFiles')}</h2>
      {file ? <FileDiffView file={file} loadKey={JSON.stringify([readKey, file, parent])} onBack={() => setSelectedFile(null)}
        load={() => rpc.call('git.diff', { ...target, sha, base: parent, file })} />
        : details.files.length ? <FileList files={details.files} onOpen={setSelectedFile} /> : <p className="muted">{t('GitInspector.noFileChanges')}</p>}
    </section>}
  </>
}

function RepositoryGraph({ rpc, repo, revision, refresh, picker }: {
  rpc: RpcConnection | null; repo: GraphRepository; revision: string; refresh: () => void; picker: ReactNode
}) {
  const [branchFilter, setBranchFilter] = useState('all')
  const [showRemote, setShowRemote] = useState(true)
  const [linesOnly, setLinesOnly] = useState(false)
  const [selection, setSelection] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const target = repo.anchor
  const readKey = JSON.stringify([target.id, target.project, revision, repo.lines[0]?.conversation.updatedAt])
  const supported = rpc?.features.includes('git-management') ?? false
  const statusRead = useGraphRead(rpc, supported ? readKey : null, rpc => rpc.call('git.status', target))
  const status = statusRead.data
  const branches = status?.branches.filter(branch => showRemote || !branch.remote) ?? []
  const ref = branchFilter === 'HEAD' || branches.some(branch => branch.ref === branchFilter) ? branchFilter : 'all'
  const localTips = !showRemote && ref === 'all' ? [...new Set(branches.map(branch => branch.sha))] : []
  const historyRead = useGraphRead(rpc, status?.git ? JSON.stringify([readKey, ref, localTips]) : null,
    rpc => rpc.call('git.history', { ...target, ref, ...(localTips.length ? { tips: localTips } : {}) }))
  const history = historyRead.data
  const more = () => historyRead.append(async (rpc, page) => {
    if (page.next === null) return page
    const next = await rpc.call('git.history', { ...target, ref, offset: page.next, tips: page.tips })
    return { ...next, commits: [...page.commits, ...next.commits] }
  })
  const can = (action: GitAction) => !!status?.git && !status.blocker && !busy && checkGitOperation('conversation', action, false, status) === null
  const execute = async (action: GitAction) => {
    if (!rpc || !can(action)) return
    setBusy(true)
    setNote(null)
    try {
      const result = await rpc.call('git.execute', { ...target, action })
      setNote({ text: t(result.state === 'conflicts' ? 'GitInspector.mergeConflictsFoundResolveTheFilesListedBelow' : 'GitInspector.gitOperationCompleted') })
      if (action.kind === 'switch') { setBranchFilter('HEAD'); setSelection(null) }
    } catch (error) {
      setNote({ text: errorText(error), error: true })
    } finally {
      refresh()
      setBusy(false)
    }
  }
  const commits = history?.commits ?? []
  const { uncommittedLines, linesBySha, unmatchedLines } = attachLinesToGraph(repo.lines, status, commits)
  const showUncommitted = !!status && status.changes > 0 && (!linesOnly || uncommittedLines.length > 0)
  const visibleCommits = linesOnly ? commits.filter(commit => linesBySha.has(commit.sha)) : commits
  const visibleShas = new Set(linesBySha.keys())
  // An edge to a filtered-out row has no lane to arrive at.
  const graph = gitGraph(linesOnly ? visibleCommits.map(commit => ({ ...commit, parents: commit.parents.filter(sha => visibleShas.has(sha)) })) : visibleCommits)
  const selectedCommit = visibleCommits.find(commit => commit.sha === selection) ?? (showUncommitted ? undefined : visibleCommits[0])
  const uncommittedSelected = showUncommitted && !selectedCommit
  const uncommittedLabel = t('LineMap.uncommitted', { count: status?.changes ?? 0 })
  const activeRef: CommitRef = { kind: status?.branch ? 'local' : 'head', name: status?.branch ?? 'HEAD', current: true }
  const switchTo = selectedCommit && status?.branches.find(branch => !branch.remote && branch.sha === selectedCommit.sha && branch.name !== status.branch
    && (!branch.worktree || branch.worktree === status.directory) && can({ kind: 'switch', ref: branch.ref }))
  const pull = { kind: 'pull' } as const
  const push: GitAction = { kind: 'push', ...(rpc?.features.includes('git-push-target') && status?.branch ? { from: status.branch } : {}) }
  const unplaced = showUncommitted ? unmatchedLines : [...unmatchedLines, ...uncommittedLines]
  const error = statusRead.error ?? historyRead.error
  return <div className="line-map-card">
    <div className="line-map-toolbar">
      {picker}
      <select className="input" data-testid="graph-branch-select" aria-label={t('LineMap.branch')} value={ref} onChange={event => { setBranchFilter(event.target.value); setSelection(null) }}>
        <option value="all">{t('GitInspector.allBranches')}</option>
        <option value="HEAD">{t('GitInspector.currentBranch')}</option>
        {branches.map(branch => <option key={branch.ref} value={branch.ref}>{shortRef(branch.ref)}</option>)}
      </select>
      <label><input type="checkbox" data-testid="graph-show-remote" checked={showRemote} onChange={event => {
        const checked = event.target.checked
        setShowRemote(checked)
        if (!checked && branchFilter.startsWith('refs/remotes/')) { setBranchFilter('all'); setSelection(null) }
      }} />{t('LineMap.showRemote')}</label>
      <label><input type="checkbox" data-testid="graph-lines-only" checked={linesOnly} onChange={event => setLinesOnly(event.target.checked)} />{t('LineMap.linesOnly')}</label>
      <div className="line-map-actions line-map-git-actions">
        <button type="button" className="tool-button" title={t('LineMap.refresh')} aria-label={t('LineMap.refresh')} disabled={!rpc || busy} onClick={() => { setNote(null); refresh() }}><RefreshIcon /></button>
        {status && <>
          <button type="button" className="button ghost" disabled={!can(pull) || !status.upstream} onClick={() => void execute(pull)}>Pull</button>
          <button type="button" className="button ghost" disabled={!can(push) || !status.remotes.length} onClick={() => void execute(push)}>Push</button>
        </>}
      </div>
    </div>
    {(note || busy) && <p className="line-map-note muted" role={note?.error ? 'alert' : 'status'}>{note?.text ?? t('GitInspector.processing')}</p>}
    <div className="line-map-split">
      <div className="line-map-history">
        {!supported && <p className="git-message muted">{t('LineMap.unavailable')}</p>}
        {error && <p className="git-message" role="alert">{error}</p>}
        {showUncommitted && <GraphCommitRow label={uncommittedLabel} refs={[activeRef]} lines={uncommittedLines} selected={uncommittedSelected} pick={() => setSelection('uncommitted')} />}
        {visibleCommits.map((commit, i) => <GraphCommitRow key={commit.sha} lane={graph[i]} commit={commit} label={commit.subject}
          refs={commitRefs(commit.refs, status?.remotes ?? []).filter(ref => showRemote || ref.kind !== 'remote')}
          lines={linesBySha.get(commit.sha) ?? []} selected={selectedCommit?.sha === commit.sha} pick={() => setSelection(commit.sha)} />)}
        {(statusRead.pending || historyRead.pending) && <p className="git-message muted" role="status">{t('GitInspector.loadingHistory')}</p>}
        {!error && !statusRead.pending && !historyRead.pending && (status?.git === false || (history && !visibleCommits.length && !showUncommitted))
          && <p className="git-message muted">{t(status?.git === false ? 'LineMap.unavailable' : 'GitInspector.noMatchingCommits')}</p>}
        {history && history.next !== null && <button type="button" className="button git-load-more" disabled={historyRead.pending} onClick={more}>{t('GitInspector.loadMore')}</button>}
      </div>
      <aside className="line-map-detail" aria-label={t('LineMap.detail')}>
        {uncommittedSelected && <>
          <div className="line-map-working-detail"><h2>{uncommittedLabel}</h2><GitRefName item={activeRef} /></div>
          <AssociatedLines lines={uncommittedLines} repo={repo} uncommitted />
        </>}
        {rpc && selectedCommit && <CommitDetails key={selectedCommit.sha} rpc={rpc} repo={repo} readKey={JSON.stringify([readKey, selectedCommit.sha])}
          commit={selectedCommit} lines={linesBySha.get(selectedCommit.sha) ?? []} showRemote={showRemote}
          switchBranch={switchTo ? { ref: switchTo.ref, run: () => void execute({ kind: 'switch', ref: switchTo.ref }) } : undefined} />}
      </aside>
    </div>
    {(!supported || status?.git === false || error || history) && unplaced.length > 0 && <section className="line-map-unmatched">
      <h2>{t('LineMap.unmatched')}</h2><LineLinks lines={unplaced.map(line => ({ ...line, branch: line.head.branch }))} />
    </section>}
  </div>
}

export function LineBranchMap() {
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const selectedConversationId = useCore(s => s.selectedConversationId)
  const nodes = useCore(s => s.nodes)
  const rpc = useCore(s => s.rpc)
  const gitRevision = useCore(s => s.gitRevision)
  const focus = useFocusCount()
  const [version, setVersion] = useState(0)
  const [picked, setPicked] = useState<{ spaceId: string; value: string } | null>(null)
  const refresh = () => setVersion(version => version + 1)
  const revision = `${gitRevision}:${focus}:${version}`
  const lines = useMemo(() => primaryMapLines(conversations, space.id), [conversations, space.id])
  const heads = useBranchReads(lines, revision, rpc)
  const reads = useMemo(() => rpc ? heads : new Map(lines.map(line => [line.id, null])), [rpc, heads, lines])
  const { repositories, offRepo, unavailable, loading } = useMemo(() => mapRepositories(lines, reads, conversations), [lines, reads, conversations])
  const repo = (picked?.spaceId === space.id ? repositories.find(repo => JSON.stringify(repo.key) === picked.value) : undefined)
    ?? repositories.find(repo => repo.lines.some(line => line.conversation.id === selectedConversationId)) ?? repositories[0]
  const links = (lines: Conversation[]) => lines.map(conversation => ({ conversation, childCount: peerChildrenOf(conversation.id, conversations).length, nodeLabel: lineNodeLabel(conversation.nodeId ?? 'local', nodes) }))
  return <section className="line-map" aria-label={t('LineShell.map')}>
    <div className="line-map-inner">
      <header className="line-map-header">
        <h1>{t('LineShell.map')}</h1>
        {!repo && rpc && lines.length > 0 && <button type="button" className="tool-button" title={t('LineMap.refresh')} aria-label={t('LineMap.refresh')} onClick={refresh}><RefreshIcon /></button>}
      </header>
      {repo && <RepositoryGraph key={JSON.stringify([space.id, repo.key])} rpc={rpc} repo={repo} revision={revision} refresh={refresh} picker={
        <select className="input" data-testid="graph-repo-select" aria-label={t('LineMap.repository')} title={repo.repository} value={JSON.stringify(repo.key)}
          onChange={event => setPicked({ spaceId: space.id, value: event.target.value })}>
          {repositories.map(repo => <option key={repo.key} value={JSON.stringify(repo.key)}>
            {t('LineMap.repoOption', { name: projectName(repo.repository), node: lineNodeLabel(repo.nodeId, nodes) })}
          </option>)}
        </select>
      } />}
      {loading && <p className="muted" role="status">{t('LineMap.loading')}</p>}
      {unavailable.length > 0 && <section className="line-map-footer"><h2>{t('LineMap.unavailable')}</h2><LineLinks lines={links(unavailable)} /></section>}
      {offRepo.length > 0 && <section className="line-map-footer"><h2>{t('LineMap.offRepo')}</h2><LineLinks lines={links(offRepo)} /></section>}
      {lines.length === 0 && <p className="muted">{t('ConversationHistory.empty')}</p>}
    </div>
  </section>
}
