import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { checkGitOperation, type Conversation, type GitAction, type GitCommit, type RpcConnection } from '@conclave/protocol'
import { openConversationDraft, selectConversation, useActiveSpace, useCore } from '../core-store'
import { lineNodeLabel } from '../conversation-history'
import { gitGraph, type GraphRow } from '../git-graph'
import { nextGraphPage, readGraphHistory, useBranchReads, useGitGraphCache, useGraphRead, type GitGraphCache, type RepositoryView } from '../git-graph-cache'
import { commitRefs, shortRef, type CommitRef } from '../git-refs'
import { getLocale, t } from '../i18n'
import { attachLinesToGraph, mapRepositories, primaryMapLines, workingTreeRows, type GraphLineEntry, type GraphRepository } from '../line-branch-map'
import { lineDisplayStatus } from '../line-status'
import { agentLabel } from '../labels'
import { peerChildrenOf } from '../peer-child-lines'
import { DEFAULT_PREFERENCES, setPreference, usePreferences } from '../preferences'
import { PanelSeparator } from './PanelSeparator'
import { CopyButton } from './CopyButton'
import { GitRefLabel, GitRefName } from './GitRefLabel'
import { FileDiffContent, FileList } from './Inspector'
import { LineStatusMark } from './LineStatusMark'
import { projectName } from './ProjectPicker'
import { AgentIcon, RefreshIcon } from './icons'
import './line-branch-map.css'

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

type LineLink = { conversation: Conversation; childCount?: number; nodeLabel?: string; branch?: string | null }

function LineLinks({ lines }: { lines: readonly LineLink[] }) {
  return <ul className="line-map-links">{lines.map(({ conversation, childCount, nodeLabel, branch }) => <li key={conversation.id}>
    <div className="line-map-link-body"><LineIdentity conversation={conversation} childCount={childCount} /></div>
    {branch && <span className="mono muted line-map-ellipsis" title={branch}>{branch}</span>}
    {nodeLabel && <span className="node-badge">{nodeLabel}</span>}
    <button type="button" className="button ghost" onClick={() => selectConversation(conversation.id)}>{t('SessionImportSettings.open')}</button>
  </li>)}</ul>
}

function FoldedLines({ label, lines }: { label: string; lines: readonly LineLink[] }) {
  if (!lines.length) return null
  return <details className="line-map-footer">
    <summary><span>{label}</span> <span className="muted">({lines.length})</span></summary>
    <LineLinks lines={lines} />
  </details>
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

function CommitDetails({ rpc, cache, view, repo, revision, commit, lines, showRemote, switchBranch }: {
  rpc: RpcConnection; cache: GitGraphCache; view: RepositoryView; repo: GraphRepository; revision: string; commit: GitCommit; lines: readonly GraphLineEntry[]; showRemote: boolean
  switchBranch?: { ref: string; run: () => void }
}) {
  const target = repo.anchor
  const sha = commit.sha
  const readKey = JSON.stringify([repo.key, sha])
  const detail = useGraphRead(cache.detail, readKey, revision, () => rpc.call('git.detail', { ...target, sha }))
  const containing = useGraphRead(cache.containing, rpc.features.includes('git-commit-branches') ? readKey : null,
    revision, () => rpc.call('git.containing', { ...target, sha }))
  const branches = containing?.data?.filter(branch => showRemote || !branch.remote)
  const details = detail?.data
  const parent = details?.parent ?? null
  const file = view.file?.sha === sha ? view.file.path : null
  const setSelectedFile = (path: string | null) => cache.update(view, { file: path ? { sha, path } : null })
  const diff = useGraphRead(cache.diff, details && file ? JSON.stringify([repo.key, sha, parent, file]) : null, revision,
    () => rpc.call('git.diff', { ...target, sha, base: parent, file: file! }))
  return <>
    <div className="git-detail-meta">
      <CopyButton text={sha} label={t('GitInspector.copyFullSha')}><span className="mono">{sha.slice(0, 7)}</span></CopyButton>
      <span>{commit.author}</span><time dateTime={commit.date}>{new Date(commit.date).toLocaleString(getLocale())}</time>
    </div>
    {detail?.error && <p className="git-message" role="alert">{detail.error}</p>}
    {!details && detail?.pending && <p className="git-message muted" role="status">{t('GitInspector.loadingCommit')}</p>}
    <pre className="git-commit-message">{details?.message ?? commit.subject}</pre>
    {branches && <div className="git-commit-branches">{branches.length === 0 ? <span className="muted">{t('GitInspector.notOnAnyBranch')}</span>
      : branches.map(({ name, remote }) => <GitRefName key={`${remote}:${name}`} item={{ name, kind: remote ? 'remote' : 'local', current: false }} />)}</div>}
    <AssociatedLines lines={lines} repo={repo} switchBranch={switchBranch} />
    {details && <section className="line-map-files">
      <h2>{t('LineMap.changedFiles')}</h2>
      {file ? <FileDiffContent file={file} shown={diff?.data ? { diff: diff.data, gone: false } : diff?.error ? { diff: null, gone: false } : null}
        onBack={() => setSelectedFile(null)} />
        : details.files.length ? <FileList files={details.files} onOpen={setSelectedFile} /> : <p className="muted">{t('GitInspector.noFileChanges')}</p>}
    </section>}
  </>
}

function RepositoryGraph({ rpc, cache, view, repo, revision, refresh, picker }: {
  rpc: RpcConnection; cache: GitGraphCache; view: RepositoryView; repo: GraphRepository; revision: string; refresh: () => void; picker: ReactNode
}) {
  const { branchFilter, showRemote, linesOnly, selection } = view
  const setSelection = (selection: string | null) => cache.update(view, { selection })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const detailRatio = usePreferences(p => p.gitGraphDetailRatio)
  const historyPane = useRef<HTMLDivElement>(null)
  const detailPane = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (historyPane.current) historyPane.current.scrollTop = view.historyScroll
    if (detailPane.current) detailPane.current.scrollTop = view.detailScroll
  }, [view])
  const target = repo.anchor
  const checkout = JSON.stringify([repo.key, target.project])
  const supported = rpc.features.includes('git-management')
  const statusRead = useGraphRead(cache.status, supported ? checkout : null, revision, () => rpc.call('git.status', target))
  const status = statusRead?.data
  const branches = status?.branches.filter(branch => showRemote || !branch.remote) ?? []
  const ref = branchFilter === 'HEAD' || branches.some(branch => branch.ref === branchFilter) ? branchFilter : 'all'
  const tips = new Set(branches.map(branch => branch.sha))
  if (status?.head) tips.add(status.head)
  const detached = ref === 'all' ? repo.lines.flatMap(({ head }) =>
    head.detached && head.checkoutExists !== false && head.headCommit && !tips.has(head.headCommit) ? [head.headCommit] : []) : []
  const detachedTips = [...new Set(detached)].sort()
  const historyTips = ref === 'all' && (!showRemote || detachedTips.length) ? [...tips, ...detachedTips] : undefined
  const historyVersion = JSON.stringify([revision, detachedTips])
  const historyKey = JSON.stringify([checkout, ref, showRemote])
  const historyRead = useGraphRead(cache.history, status?.git ? historyKey : null, historyVersion,
    previous => readGraphHistory(rpc, target, ref, historyTips, previous?.pages ?? 1), statusRead?.version === revision && !statusRead.pending)
  const history = historyRead?.data
  const canLoadMore = historyRead?.version === historyVersion && !historyRead.pending
  const more = () => {
    if (history && history.next !== null && canLoadMore) void historyRead.load(historyVersion, () => nextGraphPage(rpc, target, ref, history), true)
  }
  const liveTarget = repo.lines.some(line => line.head.path === target.project && line.head.checkoutExists !== false)
  const can = (action: GitAction) => liveTarget && !!status?.git && !status.blocker && !busy && checkGitOperation('conversation', action, false, status) === null
  const execute = async (action: GitAction) => {
    if (!can(action)) return
    setBusy(true)
    setNote(null)
    try {
      const result = await rpc.call('git.execute', { ...target, action })
      setNote({ text: t(result.state === 'conflicts' ? 'GitInspector.mergeConflictsFoundResolveTheFilesListedBelow' : 'GitInspector.gitOperationCompleted') })
      if (action.kind === 'switch') cache.update(view, { branchFilter: 'HEAD', selection: null })
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : String(error), error: true })
    } finally {
      refresh()
      setBusy(false)
    }
  }
  const commits = history?.commits ?? []
  const { uncommittedLines, linesBySha, unmatchedLines } = attachLinesToGraph(repo.lines, status, commits)
  const working = workingTreeRows(uncommittedLines, status).filter(row => !linesOnly || row.lines.length)
  const visibleCommits = linesOnly ? commits.filter(commit => linesBySha.has(commit.sha)) : commits
  const visibleShas = new Set(linesBySha.keys())
  // An edge to a filtered-out row has no lane to arrive at.
  const graph = gitGraph(linesOnly ? visibleCommits.map(commit => ({ ...commit, parents: commit.parents.filter(sha => visibleShas.has(sha)) })) : visibleCommits)
  const selectedCommit = visibleCommits.find(commit => commit.sha === selection) ?? (working.length ? undefined : visibleCommits[0])
  const selectedTree = !selectedCommit && (working.find(row => row.path === selection) ?? working[0])
  const treeLabel = (changes: number) => changes ? t('LineMap.uncommitted', { count: changes }) : t('LineMap.workingTree')
  const treeRef = (branch: string | null): CommitRef => ({ kind: branch ? 'local' : 'head', name: branch ?? 'HEAD', current: true })
  const switchTo = selectedCommit && status?.branches.find(branch => !branch.remote && branch.sha === selectedCommit.sha && branch.name !== status.branch
    && (!branch.worktree || branch.worktree === status.directory) && can({ kind: 'switch', ref: branch.ref }))
  const pull = { kind: 'pull' } as const
  const push: GitAction = { kind: 'push', ...(rpc.features.includes('git-push-target') && status?.branch ? { from: status.branch } : {}) }
  const error = statusRead?.error ?? historyRead?.error
  return <div className="line-map-card">
    <div className="line-map-toolbar">
      {picker}
      <select className="input" data-testid="graph-branch-select" aria-label={t('LineMap.branch')} value={ref} onChange={event => { cache.update(view, { branchFilter: event.target.value, selection: null }) }}>
        <option value="all">{t('GitInspector.allBranches')}</option>
        <option value="HEAD">{t('GitInspector.currentBranch')}</option>
        {branches.map(branch => <option key={branch.ref} value={branch.ref}>{shortRef(branch.ref)}</option>)}
      </select>
      <label><input type="checkbox" data-testid="graph-show-remote" checked={showRemote} onChange={event => {
        const checked = event.target.checked
        cache.update(view, { showRemote: checked, ...(!checked && branchFilter.startsWith('refs/remotes/') ? { branchFilter: 'all', selection: null } : {}) })
      }} />{t('LineMap.showRemote')}</label>
      <label><input type="checkbox" data-testid="graph-lines-only" checked={linesOnly} onChange={event => cache.update(view, { linesOnly: event.target.checked })} />{t('LineMap.linesOnly')}</label>
      <div className="line-map-actions line-map-git-actions">
        <button type="button" className="tool-button" title={t('LineMap.refresh')} aria-label={t('LineMap.refresh')} disabled={busy} onClick={() => { setNote(null); refresh() }}><RefreshIcon /></button>
        {status && <>
          <button type="button" className="button ghost" disabled={!can(pull) || !status.upstream} onClick={() => void execute(pull)}>Pull</button>
          <button type="button" className="button ghost" disabled={!can(push) || !status.remotes.length} onClick={() => void execute(push)}>Push</button>
        </>}
      </div>
    </div>
    {(note || busy) && <p className="line-map-note muted" role={note?.error ? 'alert' : 'status'}>{note?.text ?? t('GitInspector.processing')}</p>}
    <div className="line-map-split">
      <div className="line-map-history" ref={historyPane} onScroll={event => { view.historyScroll = event.currentTarget.scrollTop }}
        style={{ flexGrow: 1 - detailRatio }}>
        {!supported && <p className="git-message muted">{t('LineMap.unavailable')}</p>}
        {error && <p className="git-message" role="alert">{error}</p>}
        {working.map(row => <GraphCommitRow key={row.path} label={treeLabel(row.changes)} refs={[treeRef(row.branch)]}
          lines={row.lines} selected={selectedTree === row} pick={() => setSelection(row.path)} />)}
        {visibleCommits.map((commit, i) => <GraphCommitRow key={commit.sha} lane={graph[i]} commit={commit} label={commit.subject}
          refs={commitRefs(commit.refs, status?.remotes ?? []).filter(ref => showRemote || ref.kind !== 'remote')}
          lines={linesBySha.get(commit.sha) ?? []} selected={selectedCommit?.sha === commit.sha} pick={() => setSelection(commit.sha)} />)}
        {(!status && statusRead?.pending || !history && historyRead?.pending) && <p className="git-message muted" role="status">{t('GitInspector.loadingHistory')}</p>}
        {!error && !statusRead?.pending && !historyRead?.pending && (status?.git === false || (history && !visibleCommits.length && !working.length))
          && <p className="git-message muted">{t(status?.git === false ? 'LineMap.unavailable' : 'GitInspector.noMatchingCommits')}</p>}
        {history && history.next !== null && <button type="button" className="button git-load-more" disabled={!canLoadMore} onClick={more}>{t('GitInspector.loadMore')}</button>}
      </div>
      <PanelSeparator panelName={t('LineMap.detail')} ratio={detailRatio} onRatioChange={ratio => setPreference('gitGraphDetailRatio', ratio)}
        onReset={() => setPreference('gitGraphDetailRatio', DEFAULT_PREFERENCES.gitGraphDetailRatio)} />
      <aside className="line-map-detail" aria-label={t('LineMap.detail')} ref={detailPane}
        onScroll={event => { view.detailScroll = event.currentTarget.scrollTop }} style={{ flexGrow: detailRatio }}>
        {selectedTree && <>
          <div className="line-map-working-detail"><h2>{treeLabel(selectedTree.changes)}</h2><GitRefName item={treeRef(selectedTree.branch)} /></div>
          <AssociatedLines lines={selectedTree.lines} repo={repo} uncommitted />
        </>}
        {selectedCommit && <CommitDetails key={selectedCommit.sha} rpc={rpc} repo={repo} cache={cache} view={view} revision={revision}
          commit={selectedCommit} lines={linesBySha.get(selectedCommit.sha) ?? []} showRemote={showRemote}
          switchBranch={switchTo ? { ref: switchTo.ref, run: () => void execute({ kind: 'switch', ref: switchTo.ref }) } : undefined} />}
      </aside>
    </div>
    {(!supported || status?.git === false || error || history) && <FoldedLines label={t('LineMap.unmatched')}
      lines={unmatchedLines.map(line => ({ ...line, branch: line.head.branch }))} />}
  </div>
}

export function LineBranchMap() {
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const selectedConversationId = useCore(s => s.selectedConversationId)
  const nodes = useCore(s => s.nodes)
  const rpc = useCore(s => s.rpc)
  const gitRevision = useCore(s => s.gitRevision)
  const cache = useGitGraphCache(rpc)
  const refresh = cache.refresh
  const revision = `${gitRevision}:${cache.manualRevision}`
  const lines = useMemo(() => primaryMapLines(conversations, space.id), [conversations, space.id])
  const reads = useBranchReads(cache, space.id, lines, revision, rpc)
  const { repositories, offRepo, unavailable, loading } = useMemo(() => mapRepositories(lines, reads, conversations), [lines, reads, conversations])
  const picked = cache.picked.get(space.id)
  const repo = repositories.find(repo => JSON.stringify(repo.key) === picked)
    ?? repositories.find(repo => repo.lines.some(line => line.conversation.id === selectedConversationId)) ?? repositories[0]
  const repoKey = repo && JSON.stringify(repo.key)
  useEffect(() => {
    if (!loading && repoKey && picked !== repoKey) cache.pick(space.id, repoKey)
  }, [cache, space.id, picked, repoKey, loading])
  const links = (lines: Conversation[]) => lines.map(conversation => ({ conversation, childCount: peerChildrenOf(conversation.id, conversations).length, nodeLabel: lineNodeLabel(conversation.nodeId ?? 'local', nodes) }))
  return <section className="line-map" aria-label={t('LineShell.map')}>
    <div className="line-map-inner">
      <header className="line-map-header">
        <h1>{t('LineShell.map')}</h1>
        {!repo && rpc && lines.length > 0 && <button type="button" className="tool-button" title={t('LineMap.refresh')} aria-label={t('LineMap.refresh')} onClick={refresh}><RefreshIcon /></button>}
      </header>
      {rpc && repo && <RepositoryGraph key={JSON.stringify([space.id, repo.key])} rpc={rpc} repo={repo} cache={cache} view={cache.view(space.id, repo.key)}
        revision={`${revision}:${cache.checkoutVersion(repo.nodeId, repo.anchor.project)}`} refresh={refresh} picker={
        <select className="input" data-testid="graph-repo-select" aria-label={t('LineMap.repository')} title={repo.repository} value={JSON.stringify(repo.key)}
          onChange={event => cache.pick(space.id, event.target.value)}>
          {repositories.map(repo => <option key={repo.key} value={JSON.stringify(repo.key)}>
            {t('LineMap.repoOption', { name: projectName(repo.repository), node: lineNodeLabel(repo.nodeId, nodes) })}
          </option>)}
        </select>
      } />}
      {loading && <p className="muted" role="status">{t('LineMap.loading')}</p>}
      <FoldedLines label={t('LineMap.unavailable')} lines={links(unavailable)} />
      <FoldedLines label={t('LineMap.offRepo')} lines={links(offRepo)} />
      {lines.length === 0 && <p className="muted">{t('ConversationHistory.empty')}</p>}
    </div>
  </section>
}
