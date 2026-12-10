import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { spaceIdOf, type Conversation, type GitHistory, type GitTarget, type ProjectHead, type RpcConnection, type RpcResult } from '@conclave/protocol'
import type { BranchReads } from './line-branch-map'

class GraphRead<T> {
  data?: T
  error?: string
  version?: string
  pending?: Promise<void>

  constructor(private readonly changed: () => void) {}

  load(version: string, read: () => Promise<T>, append = false) {
    if (this.version === version && (!append || this.pending)) return this.pending
    this.version = version
    this.error = undefined
    const request = read().then(data => {
      if (this.pending === request) this.data = data
    }, error => {
      if (this.pending === request) this.error = error instanceof Error ? error.message : String(error)
    }).finally(() => {
      if (this.pending === request) {
        this.pending = undefined
        this.changed()
      }
    })
    this.pending = request
    this.changed()
    return request
  }
}

class GraphReads<T> {
  private readonly entries = new Map<string, GraphRead<T>>()
  constructor(private readonly changed: () => void, private readonly limit = Infinity) {}

  invalidate(key: string, remove: boolean) {
    const entry = this.entries.get(key)
    if (entry) {
      entry.version = undefined
      entry.pending = undefined
    }
    if (remove) this.entries.delete(key)
  }

  get(key: string) {
    const cached = this.entries.get(key)
    if (cached && this.limit === Infinity) return cached
    const entry = cached ?? new GraphRead<T>(this.changed)
    if (cached) this.entries.delete(key)
    this.entries.set(key, entry)
    if (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next()
      if (!oldest.done) this.entries.delete(oldest.value)
    }
    return entry
  }
}

type RepositoryView = {
  branchFilter: string
  showRemote: boolean
  linesOnly: boolean
  selection: string | null
  file: { sha: string; path: string } | null
  historyScroll: number
  detailScroll: number
}

export type PagedHistory = GitHistory & { pages: number }

class GitGraphCache {
  private readonly members = new Map<string, { key: string; space: string; node: string; paths: string[] }>()
  private readonly checkoutVersions = new Map<string, number>()
  private tick = 0
  private readonly listeners = new Set<() => void>()
  private readonly views = new Map<string, RepositoryView>()
  readonly picked = new Map<string, string>()
  manualRevision = 0
  branchRevision = 0

  snapshot = () => this.tick
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  changed = () => {
    this.tick++
    for (const listener of this.listeners) listener()
  }

  readonly branches = new GraphReads<ProjectHead[]>(() => { this.branchRevision++; this.changed() })
  readonly status = new GraphReads<RpcResult<'git.status'>>(this.changed)
  readonly history = new GraphReads<PagedHistory>(this.changed, 32)
  readonly detail = new GraphReads<RpcResult<'git.detail'>>(this.changed, 128)
  readonly containing = new GraphReads<RpcResult<'git.containing'>>(this.changed, 128)
  readonly diff = new GraphReads<RpcResult<'git.diff'>>(this.changed, 32)

  constructor(rpc?: RpcConnection) {
    // A peer can go offline or a Line can change projects while the graph is unmounted.
    rpc?.on('conversations.deleted', ({ id }) => this.forgetMember(id, true))
    rpc?.on('conversations.changed', ({ conversation }) => {
      const member = this.members.get(conversation.id)
      if (member && (conversation.nodeOffline || conversation.archivedAt != null || conversation.deletion?.state === 'running' ||
        member.space !== spaceIdOf(conversation) || member.node !== (conversation.nodeId ?? 'local') ||
        member.paths.length !== conversation.projectPaths.length || member.paths.some((path, i) => path !== conversation.projectPaths[i]))) {
        this.forgetMember(conversation.id)
      }
    })
  }

  branchEntry(line: Conversation, anchors: boolean) {
    const node = line.nodeId ?? 'local'
    // Older local cores return only the live checkout; federated peers can have their own version.
    const key = JSON.stringify([node, line.projectPaths, anchors || node !== 'local' ? line.id : null])
    const previous = this.members.get(line.id)
    if (previous && previous.key !== key) this.forgetMember(line.id)
    this.members.set(line.id, { key, space: spaceIdOf(line), node, paths: line.projectPaths })
    return { id: line.id, entry: this.branches.get(key) }
  }

  retainMembers(space: string, current: Set<string>) {
    for (const [id, member] of this.members) if (member.space === space && !current.has(id)) this.forgetMember(id)
  }

  private forgetMember(id: string, remove = false) {
    const member = this.members.get(id)
    if (!member) return
    this.members.delete(id)
    const others = [...this.members.values()].filter(other => other.node === member.node)
    if (!others.some(other => other.key === member.key)) this.branches.invalidate(member.key, remove)
    for (const path of member.paths) {
      if (others.some(other => other.paths.includes(path))) continue
      const key = JSON.stringify([member.node, path])
      this.checkoutVersions.set(key, this.checkoutVersion(member.node, path) + 1)
    }
  }

  checkoutVersion(node: string, path: string) {
    return this.checkoutVersions.get(JSON.stringify([node, path])) ?? 0
  }

  view(space: string, repo: string) {
    const key = JSON.stringify([space, repo])
    let view = this.views.get(key)
    if (!view) {
      view = { branchFilter: 'all', showRemote: true, linesOnly: false, selection: null, file: null, historyScroll: 0, detailScroll: 0 }
      this.views.set(key, view)
    }
    return view
  }

  update(view: RepositoryView, patch: Partial<RepositoryView>) {
    Object.assign(view, patch)
    this.changed()
  }

  pick(space: string, key: string) {
    this.picked.set(space, key)
    this.changed()
  }

  refresh = () => {
    this.manualRevision++
    this.changed()
  }
}

const caches = new WeakMap<RpcConnection, GitGraphCache>()
const disconnected = new GitGraphCache()

export function useGitGraphCache(rpc: RpcConnection | null) {
  let cache = rpc && caches.get(rpc)
  if (!cache) {
    cache = rpc ? new GitGraphCache(rpc) : disconnected
    if (rpc) caches.set(rpc, cache)
  }
  useSyncExternalStore(cache.subscribe, cache.snapshot, cache.snapshot)
  return cache
}

export type { GitGraphCache, RepositoryView }

export function useGraphRead<T>(reads: GraphReads<T>, key: string | null, version: string, read: (previous?: T) => Promise<T>, enabled = true) {
  const entry = key === null ? undefined : reads.get(key)
  useEffect(() => {
    if (enabled) void entry?.load(version, () => read(entry.data))
  }, [entry, version, enabled])
  return entry
}

export function useBranchReads(cache: GitGraphCache, space: string, lines: readonly Conversation[], revision: string, rpc: RpcConnection | null): BranchReads {
  const anchors = rpc?.features.includes('conversation-git-anchors')
  const projects = useMemo(() => lines.filter(line => line.projectPaths.length > 0 && !line.nodeOffline)
    .map(line => cache.branchEntry(line, !!anchors)), [cache, lines, anchors])
  const supported = rpc?.features.includes('conversation-branches')
  useEffect(() => {
    cache.retainMembers(space, new Set(projects.map(project => project.id)))
    if (!rpc || !supported) return
    let current = true
    // Different Lines in one directory have distinct persisted anchors. Core shares the checkout reads.
    const missing = projects.filter(({ entry }) => entry.version !== revision)
    const refresh = async () => {
      for (let start = 0; start < missing.length && current; start += 6) {
        await Promise.all(missing.slice(start, start + 6).map(({ id, entry }) =>
          entry.load(revision, () => rpc.call('conversations.branches', { id, includeRepository: true }))))
      }
    }
    void refresh()
    return () => { current = false }
  }, [cache, space, rpc, supported, revision, projects])
  return useMemo(() => {
    const heads = new Map<string, ProjectHead[] | null>()
    for (const { id, entry } of projects) {
      if (entry.data) heads.set(id, entry.data)
      else if (entry.error || !supported) heads.set(id, null)
    }
    return heads
  }, [projects, supported, cache.branchRevision])
}

export async function nextGraphPage(rpc: RpcConnection, target: GitTarget, ref: string, previous: PagedHistory): Promise<PagedHistory> {
  if (previous.next === null) return previous
  const result = await rpc.call('git.history', { ...target, ref, offset: previous.next, tips: previous.tips })
  return { ...result, commits: [...previous.commits, ...result.commits], pages: previous.pages + 1 }
}

export async function readGraphHistory(rpc: RpcConnection, target: GitTarget, ref: string, tips: string[] | undefined, pages: number) {
  const result = await rpc.call('git.history', { ...target, ref, ...(tips ? { tips } : {}) })
  let history: PagedHistory = { ...result, pages: 1 }
  while (history.pages < pages && history.next !== null) history = await nextGraphPage(rpc, target, ref, history)
  return history
}
