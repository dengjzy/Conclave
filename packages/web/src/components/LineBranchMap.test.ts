import { beforeEach, expect, it, vi } from 'vitest'
import type { Conversation, GitBranch, GitCommit, GitStatus, ProjectHead } from '@conclave/protocol'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { attachLinesToGraph, mapRepositories, primaryMapLines, workingTreeRows, type GraphLineEntry } from '../line-branch-map'
import { usePreferences } from '../preferences'
import { LineBranchMap } from './LineBranchMap'

type HookSlot = { kind: 'state' | 'ref'; value: unknown }
  | { kind: 'memo' | 'effect'; deps?: readonly unknown[]; value: unknown }

const hooks = vi.hoisted(() => {
  const effects: (() => void)[] = []
  const nodes: { type: unknown; props: Record<string, unknown> }[] = []
  return { scope: { path: 'root', cursor: 0, child: 0 }, slots: new Map<string, HookSlot>(), effects, nodes }
})
vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>()
  const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  return {
    ...react,
    useState<T>(initial: T | (() => T)) {
      const slot = `${hooks.scope.path}:${hooks.scope.cursor++}`
      if (hooks.slots.get(slot)?.kind !== 'state') hooks.slots.set(slot, { kind: 'state', value: typeof initial === 'function' ? Reflect.apply(initial, undefined, []) : initial })
      return [hooks.slots.get(slot)?.value, (next: T | ((previous: T) => T)) => {
        hooks.slots.set(slot, { kind: 'state', value: typeof next === 'function' ? Reflect.apply(next, undefined, [hooks.slots.get(slot)?.value]) : next })
      }]
    },
    useRef(initial: unknown) {
      const slot = `${hooks.scope.path}:${hooks.scope.cursor++}`
      if (hooks.slots.get(slot)?.kind !== 'ref') hooks.slots.set(slot, { kind: 'ref', value: { current: initial } })
      return hooks.slots.get(slot)?.value
    },
    useMemo<T>(read: () => T, deps: readonly unknown[]) {
      const slot = `${hooks.scope.path}:${hooks.scope.cursor++}`
      const previous = hooks.slots.get(slot)
      if (previous?.kind !== 'memo' || changed(previous.deps, deps)) hooks.slots.set(slot, { kind: 'memo', deps, value: read() })
      return hooks.slots.get(slot)?.value
    },
    useEffect(run: () => void | (() => void), deps?: readonly unknown[]) {
      const slot = `${hooks.scope.path}:${hooks.scope.cursor++}`
      const previous = hooks.slots.get(slot)
      if (previous?.kind !== 'effect' || changed(previous.deps, deps)) hooks.effects.push(() => {
        if (previous?.kind === 'effect' && typeof previous.value === 'function') previous.value()
        hooks.slots.set(slot, { kind: 'effect', deps, value: run() })
      })
    }
  }
})

function trackedType(type: Parameters<typeof import('react/jsx-runtime').jsx>[0], props: unknown, key?: unknown) {
  if (typeof type === 'string' && props && typeof props === 'object') hooks.nodes.push({ type, props: Object.fromEntries(Object.entries(props)) })
  if (typeof type !== 'function') return type
  const path = `${hooks.scope.path}/${type.name}:${key ?? hooks.scope.child++}`
  return (props: unknown) => {
    const parent = hooks.scope
    hooks.scope = { path, cursor: 0, child: 0 }
    try { return Reflect.apply(type, undefined, [props]) }
    finally { hooks.scope = parent }
  }
}

vi.mock('react/jsx-runtime', async importOriginal => {
  const runtime = await importOriginal<typeof import('react/jsx-runtime')>()
  const capture = ([type, props, key]: Parameters<typeof runtime.jsx>) => runtime.jsx(trackedType(type, props, key), props, key)
  return { ...runtime, jsx: (...args: Parameters<typeof runtime.jsx>) => capture(args), jsxs: (...args: Parameters<typeof runtime.jsxs>) => capture(args) }
})

vi.mock('react/jsx-dev-runtime', async importOriginal => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  return { ...runtime, jsxDEV: (...[type, props, key, ...rest]: Parameters<typeof runtime.jsxDEV>) =>
    runtime.jsxDEV(trackedType(type, props, key), props, key, ...rest) }
})

beforeEach(() => hooks.slots.clear())

function interact(prop: string, value: unknown, event = 'onClick', detail?: unknown) {
  const handler = hooks.nodes.find(node => node.props[prop] === value && typeof node.props[event] === 'function')?.props[event]
  if (typeof handler !== 'function') throw new Error(`No ${event} handler for ${prop}=${value}`)
  handler(detail)
}

const head: ProjectHead & { branch: string } = { path: '/repo', repository: '/repo', branch: 'trunk', detached: false }
const date = '2026-06-01T12:00:00.000Z'
const base: GitCommit = { sha: 'a'.repeat(40), parents: [], subject: 'Base commit', author: 'Ada', date, refs: ['origin/shared'] }
const tip: GitCommit = { ...base, sha: 'b'.repeat(40), parents: [base.sha], subject: 'Local tip', refs: ['HEAD -> trunk'] }
const remoteTip: GitCommit = { ...tip, sha: 'c'.repeat(40), subject: 'Remote tip', refs: ['origin/future'] }
const olderTip: GitCommit = { ...base, sha: 'd'.repeat(40), subject: 'Older branch tip', refs: ['older'] }
const branch = (name: string, sha: string, remote: string | null = null): GitBranch => ({
  name, sha, remote, ref: remote ? `refs/remotes/${remote}/${name}` : `refs/heads/${name}`, upstream: null, worktree: null, protected: false
})
const status: GitStatus = {
  git: true, directory: '/repo', branch: 'trunk', head: tip.sha, upstream: 'origin/trunk', ahead: 0, behind: 0, changes: 0,
  branches: [branch('trunk', tip.sha), branch('future', remoteTip.sha, 'origin')], remotes: ['origin'], blocker: null, operation: null, conflicts: []
}
const entry = (n: number, project: Partial<typeof head> = {}): GraphLineEntry => ({ conversation: { ...chat, id: id(n) }, head: { ...head, ...project }, childCount: 0 })
const child: Conversation = { ...chat, id: id(20), title: 'Embedded Line', updatedAt: 15, origin: { source: 'conclave://line', externalId: chat.id } }
const indexed = (...lines: Conversation[]) => Object.fromEntries(lines.map(line => [line.id, line]))

it('groups primary Lines by node and repository and routes through the live main checkout', () => {
  const linked = { ...chat, id: id(11), projectPaths: ['/worktree'], updatedAt: 5 }
  const remote = { ...chat, id: id(12), nodeId: 'other', updatedAt: 5 }
  const separate = { ...chat, id: id(13), projectPaths: ['/elsewhere'], updatedAt: 5 }
  const archivedChild = { ...child, id: id(21), archivedAt: 10 }
  const conversations = indexed(chat, linked, remote, separate, child, archivedChild)
  const reads = new Map([[chat.id, [head]], [linked.id, [{ ...head, path: '/worktree', branch: 'work' }]], [remote.id, [head]],
    [separate.id, [{ ...head, path: '/elsewhere', repository: undefined }]], [child.id, [head]]])
  const { repositories } = mapRepositories(primaryMapLines(conversations, space.id), reads, conversations)
  expect(repositories.map(repo => [repo.key, repo.lines.map(line => [line.conversation.id, line.childCount])])).toEqual([
    ['local\0/elsewhere', [[separate.id, 0]]], ['local\0/repo', [[linked.id, 0], [chat.id, 1]]], ['other\0/repo', [[remote.id, 0]]]
  ])
  expect(repositories[1]?.anchor).toEqual({ kind: 'conversation', id: chat.id, project: '/repo' })
})

it('keeps non-Git Lines separate from offline or failed-read Lines and pending reads', () => {
  const folder = { ...chat, id: id(11) }
  const scratch = { ...chat, id: id(12), projectPaths: [] }
  const failed = { ...chat, id: id(13) }
  const offline = { ...chat, id: id(14), nodeOffline: true }
  const reads = new Map([[folder.id, [{ ...head, branch: null }]], [failed.id, null], [offline.id, [head]]])
  const sections = mapRepositories([chat, folder, scratch, failed, offline], reads, indexed(chat, folder, scratch, failed, offline))
  expect(sections).toEqual({ repositories: [], offRepo: [folder, scratch], unavailable: [failed, offline], loading: true })
})

it('attaches dirty checkouts separately, then matches exact local tips and keeps unmatched Lines', () => {
  const dirty = entry(11)
  const linked = entry(12, { path: '/worktree', branch: 'work' })
  const missing = entry(13, { path: '/older', branch: 'older' })
  const remoteOnly = entry(14, { path: '/future', branch: 'future' })
  const state = { ...status, changes: 2, branches: [...status.branches, branch('work', base.sha), branch('older', olderTip.sha)] }
  expect(attachLinesToGraph([dirty, linked, missing, remoteOnly], state, [tip, base, remoteTip])).toEqual({
    uncommittedLines: [dirty], linesBySha: new Map([[base.sha, [linked]]]), unmatchedLines: [missing, remoteOnly]
  })
  const recordedDirty = { ...dirty, head: { ...dirty.head, changes: 1 } }
  expect(attachLinesToGraph([recordedDirty], status, [tip]).uncommittedLines).toEqual([recordedDirty])
})

it('attaches a detached Line to the checked-out HEAD but not to a different detached worktree', () => {
  const own = entry(11, { detached: true, branch: tip.sha.slice(0, 7) })
  const other = entry(12, { path: '/worktree', detached: true, branch: base.sha.slice(0, 7) })
  const detached = { ...status, branch: null }
  expect(attachLinesToGraph([own, other], detached, [tip, base])).toEqual({
    uncommittedLines: [], linesBySha: new Map([[tip.sha, [own]]]), unmatchedLines: [other]
  })
  expect(attachLinesToGraph([own], { ...detached, changes: 1 }, [tip]).uncommittedLines).toEqual([own])
})

it('keeps historical shared Lines at their recorded commits while other checkouts work', () => {
  const idle = entry(1, { isWorktree: false, anchorCommit: base.sha, headCommit: tip.sha, changes: 2 })
  const active = { ...entry(2, { isWorktree: false }), conversation: { ...chat, starting: true } }
  const live = entry(3, { isWorktree: true, path: '/linked', branch: 'work', headCommit: olderTip.sha, anchorCommit: base.sha })
  const dirty = entry(4, { isWorktree: true, path: '/work', branch: 'topic', changes: 3, headCommit: base.sha })
  const state = { ...status, changes: 2 }
  const { linesBySha, uncommittedLines } = attachLinesToGraph([idle, active, live, dirty], state, [tip, base, olderTip])
  expect(linesBySha).toEqual(new Map([[base.sha, [idle]], [olderTip.sha, [live]]]))
  expect(workingTreeRows(uncommittedLines, state)).toEqual([
    { path: '/repo', branch: 'trunk', changes: 2, lines: [active] },
    { path: '/work', branch: 'topic', changes: 3, lines: [dirty] }
  ])
  expect(workingTreeRows(attachLinesToGraph([active], status, []).uncommittedLines, status)[0]).toMatchObject({ changes: 0, lines: [active] })
})

it('retains the repository of a deleted worktree and respects resolved, baseline and outside anchors', () => {
  const missing = { ...head, branch: null, path: '/gone', checkoutExists: false, isWorktree: true, anchorCommit: olderTip.sha }
  const remapped: GraphLineEntry = { ...entry(1), head: { ...missing, resolvedCommit: tip.sha, anchorSource: 'patch' } }
  const outside: GraphLineEntry = { ...entry(2), head: { ...missing, anchorSource: 'outside' } }
  const legacy = entry(3, { startCommit: base.sha })
  const paged = entry(4, { resolvedCommit: olderTip.sha, startCommit: base.sha })
  expect(attachLinesToGraph([remapped, outside, legacy, paged], status, [tip, base])).toEqual({
    uncommittedLines: [], linesBySha: new Map([[tip.sha, [remapped]], [base.sha, [legacy]]]), unmatchedLines: [outside, paged]
  })
  const removed = { ...remapped.conversation, projectPaths: ['/gone'] }
  const reads = new Map([[removed.id, [remapped.head]]])
  const mapped = mapRepositories([removed], reads, indexed(removed))
  expect(mapped.offRepo).toEqual([])
  expect(mapped.repositories[0]).toMatchObject({ repository: '/repo', anchor: { project: '/gone', id: removed.id } })
})

function unmountGraph() {
  for (const slot of hooks.slots.values()) if (slot.kind === 'effect' && typeof slot.value === 'function') slot.value()
  hooks.slots.clear()
}

function testGraph({ state = status, paginate = false, routeRemote = false, anchors = true }: {
  state?: GitStatus; paginate?: boolean; routeRemote?: boolean; anchors?: boolean
} = {}) {
  seedSpace()
  const parent = routeRemote ? { ...chat, nodeId: node.id } : chat
  const recent = { ...chat, id: id(14), title: 'Recent Line', updatedAt: 25, projectPaths: ['/second'] }
  const discussion = { ...chat, id: id(15), title: 'Discussion Line', projectPaths: [] }
  const archived = { ...chat, id: id(16), title: 'Archived Line', archivedAt: 15 }
  const privateLine = { ...chat, id: id(17), title: 'Private Line', spaceId: 'private' }
  const older = { ...chat, id: id(18), title: 'Paged Line' }
  useCore.setState({ section: 'map', selectedConversationId: parent.id,
    conversations: indexed(parent, child, discussion, archived, privateLine, ...(routeRemote ? [recent] : []), ...(paginate ? [older] : [])) })
  const client = wire(['conversation-branches', ...(anchors ? ['conversation-git-anchors'] : []), 'git-management', 'git-commit-branches', 'git-push-target'])
  const heads = new Map<string, ProjectHead>()
  let sent = 0
  const frame = () => {
    hooks.scope = { path: 'root', cursor: 0, child: 0 }
    hooks.effects.length = 0
    hooks.nodes.length = 0
    const html = render(LineBranchMap, {})
    for (const effect of hooks.effects) effect()
    return html
  }
  const update = async () => {
    for (let i = 0; i < 15; i++) {
      const html = frame()
      const pending = client.sent.slice(sent)
      sent += pending.length
      for (const frame of pending) {
        const { params } = frame
        const commits = params.offset ? [olderTip] : params.tips ? [tip, base] : params.ref === 'refs/remotes/origin/future' ? [remoteTip, base] : [tip, remoteTip, base]
        const response: Record<string, unknown> = {
          'nodes.list': [node],
          'conversations.branches': [heads.get(String(params.id)) ?? (params.id === recent.id ? { ...head, path: '/second', repository: '/second' } : params.id === older.id ? { ...head, branch: 'older' } : head)],
          'git.status': paginate ? { ...state, branches: [...state.branches, branch('older', olderTip.sha)] } : state,
          'git.history': { commits, tips: params.tips ?? [tip.sha, remoteTip.sha], next: paginate && !params.offset ? 100 : null },
          'git.detail': { commit: commits.find(commit => commit.sha === params.sha) ?? olderTip, message: 'Full commit message', parent: base.sha,
            files: [{ path: 'src/start.ts', oldPath: null, kind: 'modified', additions: 1, deletions: 0 }] },
          'git.containing': [{ name: 'trunk', remote: false }, { name: 'origin/trunk', remote: true }],
          'git.diff': { diff: '@@ -0,0 +1 @@\n+graph_fixture_marker', truncated: false },
          'git.execute': { state: 'done' }
        }
        if (!Object.hasOwn(response, frame.method)) throw new Error(`Unexpected RPC: ${frame.method}`)
        client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: response[frame.method] }))
      }
      await new Promise(resolve => setTimeout(resolve, 0))
      if (!pending.length && !hooks.effects.length) return html
    }
    throw new Error('Graph did not settle')
  }
  return { ...client, update, frame, heads }
}

it('renders a per-repository SVG graph anchored to the selected remote Line, with primary Line pills', async () => {
  const { update, sent } = testGraph({ routeRemote: true })
  const html = await update()
  for (const testId of ['graph-repo-select', 'graph-branch-select', 'graph-show-remote', 'graph-lines-only', 'graph-commit-row', 'graph-line-pill']) {
    expect(html).toContain(`data-testid="${testId}"`)
  }
  expect(html).toContain('repo (Bench)')
  expect(html).toContain('second (Local)')
  expect(html).toContain('class="git-graph"')
  expect(html).toMatch(/<path d="[^"]+" data-color="1"/)
  expect(html).toContain('class="git-ref" data-kind="local"')
  expect(html).toContain('class="git-ref" data-kind="remote"')
  expect(html).toContain('+1 child')
  expect(html).toContain('Commits with sessions only')
  expect(html).toContain('Sessions outside Git')
  expect(html).toContain('Discussion Line')
  expect(html).not.toMatch(/Embedded Line|Archived Line|Private Line|Merge draft|<canvas/)
  expect(sent.filter(frame => frame.method === 'git.status').map(frame => frame.params)).toEqual([
    { kind: 'conversation', id: chat.id, project: '/repo' }
  ])
  expect(sent.filter(frame => frame.method === 'conversations.branches').map(frame => frame.params.id)).not.toContain(child.id)
  interact('data-testid', 'graph-repo-select', 'onChange', { target: { value: JSON.stringify('local\0/second') } })
  await update()
  expect(sent.findLast(frame => frame.method === 'git.status')?.params).toMatchObject({ id: id(14), project: '/second' })
})

it('opens the Line pill without inspecting its row, and filters to rows with sessions', async () => {
  const clean = testGraph()
  expect((await clean.update()).match(/data-testid="graph-commit-row"/g)).toHaveLength(3)
  interact('data-testid', 'graph-lines-only', 'onChange', { target: { checked: true } })
  const filtered = await clean.update()
  expect(filtered.match(/data-testid="graph-commit-row"/g)).toHaveLength(1)
  expect(filtered).not.toContain('Remote tip')
  const stopPropagation = vi.fn()
  interact('data-testid', 'graph-line-pill', 'onClick', { stopPropagation })
  expect(stopPropagation).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({ section: 'conversations', selectedConversationId: chat.id })
  hooks.slots.clear()
  const dirty = testGraph({ state: { ...status, changes: 2 } })
  expect(await dirty.update()).toContain('Uncommitted changes (2)')
  interact('data-testid', 'graph-lines-only', 'onChange', { target: { checked: true } })
  const dirtyOnly = await dirty.update()
  expect(dirtyOnly).toContain('data-testid="graph-uncommitted-row" data-selected="true"')
  expect(dirtyOnly).toContain('data-testid="graph-line-pill"')
  expect(dirtyOnly).not.toContain('data-testid="graph-commit-row"')
})

it('saves the dragged detail width, nudges it with the keyboard and restores the default', async () => {
  const client = testGraph()
  const saved = vi.fn()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem: saved } })
  try {
    await client.update()
    const separator = hooks.nodes.find(node => node.props.role === 'separator')
    const ref = separator?.props.ref
    if (!ref || typeof ref !== 'object') throw new Error('Missing separator ref')
    const target = { offsetWidth: 12, parentElement: { getBoundingClientRect: () => ({ left: 0, width: 1012 }) },
      setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() }
    Object.assign(ref, { current: target })
    interact('role', 'separator', 'onPointerDown', { button: 0, pointerId: 1, clientX: 406, currentTarget: target, preventDefault() {} })
    interact('role', 'separator', 'onPointerUp', { pointerId: 1, currentTarget: target })
    expect(usePreferences.getState().gitGraphDetailRatio).toBe(0.6)
    hooks.slots.clear()
    expect(await client.update()).toContain('aria-valuenow="60"')
    interact('role', 'separator', 'onKeyDown', { key: 'ArrowLeft', preventDefault() {} })
    expect(saved).toHaveBeenLastCalledWith('conclave.preferences', expect.stringContaining('"gitGraphDetailRatio":0.62'))
    interact('role', 'separator', 'onDoubleClick')
    expect(usePreferences.getState().gitGraphDetailRatio).toBe(0.4)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

it('resets a hidden remote selection, reads only distinct local tips, and omits remote ref labels', async () => {
  const { update, sent } = testGraph({ state: { ...status, branches: [...status.branches, branch('same-tip', tip.sha)] } })
  await update()
  interact('data-testid', 'graph-branch-select', 'onChange', { target: { value: 'refs/remotes/origin/future' } })
  expect(await update()).toContain('value="refs/remotes/origin/future" selected=""')
  interact('data-testid', 'graph-show-remote', 'onChange', { target: { checked: false } })
  const local = await update()
  expect(sent.findLast(frame => frame.method === 'git.history')?.params).toMatchObject({ ref: 'all', tips: [tip.sha] })
  expect(local).toContain('value="all" selected=""')
  expect(local).not.toMatch(/refs\/remotes\/|data-kind="remote"|Remote tip/)
})

it('loads more from the same tips, attaches the newly visible Line, and opens its commit diff', async () => {
  const { update, sent } = testGraph({ paginate: true })
  expect(await update()).toContain('Sessions outside this view')
  interact('children', 'Load more')
  const extended = await update()
  expect(sent.findLast(frame => frame.method === 'git.history')?.params).toMatchObject({ offset: 100, tips: [tip.sha, remoteTip.sha] })
  expect(extended).not.toContain('Sessions outside this view')
  expect(extended).toContain('Older branch tip')
  const rows = hooks.nodes.filter(node => node.props['data-testid'] === 'graph-commit-row')
  const selectCommit = rows.at(-1)?.props.onClick
  if (typeof selectCommit !== 'function') throw new Error('Commit row is not selectable')
  selectCommit()
  expect(await update()).toContain('Full commit message')
  expect(sent.findLast(frame => frame.method === 'git.detail')?.params).toMatchObject({ sha: olderTip.sha })
  expect(sent.findLast(frame => frame.method === 'git.containing')?.params).toMatchObject({ sha: olderTip.sha })
  interact('title', 'src/start.ts')
  expect(await update()).toContain('graph_fixture_marker')
  expect(sent.findLast(frame => frame.method === 'git.diff')?.params).toMatchObject({ sha: olderTip.sha, base: base.sha, file: 'src/start.ts' })
  interact('aria-label', 'Back to file list')
  expect(await update()).toContain('class="changed-file"')
})


it('restores the selected repository, filters, paged commit and its diff on the first frame after remount without a read', async () => {
  const { update, frame, sent } = testGraph({ paginate: true, routeRemote: true })
  await update()
  interact('data-testid', 'graph-repo-select', 'onChange', { target: { value: JSON.stringify('local\0/repo') } })
  await update()
  interact('data-testid', 'graph-branch-select', 'onChange', { target: { value: 'refs/heads/trunk' } })
  interact('data-testid', 'graph-show-remote', 'onChange', { target: { checked: false } })
  interact('data-testid', 'graph-lines-only', 'onChange', { target: { checked: true } })
  await update()
  interact('children', 'Load more')
  await update()
  interact('data-testid', 'graph-commit-row')
  await update()
  interact('title', 'src/start.ts')
  const before = await update()
  expect(before).toContain('Older branch tip')
  expect(before).toContain('graph_fixture_marker')
  expect(before).toContain('value="refs/heads/trunk" selected=""')
  expect(before).not.toContain('data-kind="remote"')
  const calls = sent.length
  unmountGraph()
  for (const html of [frame(), await update()]) {
    expect(html).toContain('repo (Local)</option></select>')
    expect(html).toContain('value="refs/heads/trunk" selected=""')
    expect(html).toContain('data-testid="graph-lines-only" checked=""')
    expect(html).not.toContain('data-testid="graph-show-remote" checked=""')
    expect(html).toContain('aria-pressed="true" title="Older branch tip"')
    expect(html).toContain('graph_fixture_marker')
  }
  expect(sent).toHaveLength(calls)
})

it('keeps the paged history and diff visible while git.changed or a manual refresh revalidates', async () => {
  const state = { ...status }
  const { update, frame, sent } = testGraph({ paginate: true, state })
  await update()
  interact('children', 'Load more')
  await update()
  interact('data-testid', 'graph-commit-row')
  await update()
  interact('title', 'src/start.ts')
  await update()
  for (const trigger of ['notification', 'button']) {
    const calls = sent.length
    state.changes++
    if (trigger === 'notification') useCore.setState(s => ({ gitRevision: s.gitRevision + 1 }))
    else interact('aria-label', 'Refresh')
    for (const html of [frame(), frame()]) {
      expect(html).toContain('Older branch tip')
      expect(html).toContain('graph_fixture_marker')
      expect(html).toContain('Full commit message')
    }
    expect(sent.slice(calls).map(frame => frame.method)).toContain('git.status')
    const refreshed = await update()
    expect(refreshed).toContain(`Uncommitted changes (${state.changes})`)
    expect(refreshed).toContain('Older branch tip')
    expect(sent.slice(calls).filter(frame => frame.method === 'git.history').map(frame => frame.params.offset)).toEqual([undefined, 100])
  }
})

it('reads new Lines incrementally without fetching graph history again for a title edit or shared checkout', async () => {
  const { update, sent } = testGraph()
  await update()
  const initial = sent.length
  const added = { ...chat, id: id(30), title: 'Another Line' }
  useCore.setState(s => ({ conversations: { ...s.conversations, [added.id]: added, [chat.id]: { ...chat, title: 'Renamed Line', updatedAt: 100 } } }))
  const html = await update()
  expect(html).toContain('Another Line')
  expect(html).toContain('Renamed Line')
  expect(sent.slice(initial).map(frame => [frame.method, frame.params.id])).toEqual([['conversations.branches', added.id]])
  unmountGraph()
  const legacy = testGraph({ anchors: false, paginate: true })
  expect(await legacy.update()).toContain('Paged Line')
  expect(legacy.sent.filter(frame => frame.method === 'conversations.branches')).toHaveLength(1)
})

it('isolates filters and selected files by space and all cached reads by RPC connection', async () => {
  const first = testGraph()
  await first.update()
  interact('data-testid', 'graph-lines-only', 'onChange', { target: { checked: true } })
  await first.update()
  interact('title', 'src/start.ts')
  const saved = await first.update()
  expect(saved).toContain('graph_fixture_marker')
  unmountGraph()
  useCore.setState({ spaces: [space, { ...space, id: 'private' }] })
  usePreferences.setState({ activeSpaceId: 'private' })
  const privateSpace = await first.update()
  expect(privateSpace.match(/data-testid="graph-commit-row"/g)).toHaveLength(3)
  expect(privateSpace).not.toMatch(/graph_fixture_marker|Side chat/)
  unmountGraph()
  usePreferences.setState({ activeSpaceId: space.id })
  const restored = first.frame()
  expect(restored).toContain('graph_fixture_marker')
  expect(restored.match(/data-testid="graph-commit-row"/g)).toHaveLength(1)
  unmountGraph()
  const second = testGraph()
  expect(second.frame()).not.toMatch(/Older branch tip|data-testid="graph-commit-row"|graph_fixture_marker/)
  expect((await second.update()).match(/data-testid="graph-commit-row"/g)).toHaveLength(3)
  expect(second.sent.map(frame => frame.method)).toContain('git.history')
})


it('revalidates all-branch history when a Line contributes a live detached worktree tip, including in the local-only filter', async () => {
  const { update, frame, sent, heads } = testGraph()
  await update()
  const detachedLine = { ...chat, id: id(27), projectPaths: ['/detached'] }
  heads.set(detachedLine.id, { ...head, path: '/detached', branch: olderTip.sha.slice(0, 7), headCommit: olderTip.sha, detached: true, isWorktree: true })
  useCore.setState(s => ({ conversations: { ...s.conversations, [detachedLine.id]: detachedLine } }))
  expect(frame()).toContain('Local tip')
  await update()
  expect(sent.findLast(frame => frame.method === 'git.history')?.params.tips).toEqual([tip.sha, remoteTip.sha, olderTip.sha])
  interact('data-testid', 'graph-show-remote', 'onChange', { target: { checked: false } })
  await update()
  expect(sent.findLast(frame => frame.method === 'git.history')?.params.tips).toEqual([tip.sha, olderTip.sha])
})


it('revalidates a returning Line incrementally and refreshes a checkout after its last Line reconnects off-page', async () => {
  const state = { ...status }
  const { rpc, frame, update, sent } = testGraph({ state })
  const sibling = { ...chat, id: id(40) }
  useCore.setState(s => ({ conversations: { ...s.conversations, [sibling.id]: sibling } }))
  await update()
  const before = sent.length
  useCore.setState(s => ({ conversations: { ...s.conversations, [sibling.id]: { ...sibling, archivedAt: 25 } } }))
  await update()
  useCore.setState(s => ({ conversations: { ...s.conversations, [sibling.id]: sibling } }))
  await update()
  expect(sent.slice(before).map(frame => [frame.method, frame.params.id])).toEqual([['conversations.branches', sibling.id]])

  unmountGraph()
  for (const line of [chat, sibling]) {
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: { ...line, nodeOffline: true } } }))
  }
  state.changes = 4
  const reconnect = sent.length
  expect(frame()).toContain('Local tip')
  expect(await update()).toContain('Uncommitted changes (4)')
  const reads = sent.slice(reconnect).map(frame => frame.method)
  expect(reads.filter(method => method === 'conversations.branches')).toHaveLength(2)
  expect(reads.filter(method => method === 'git.status')).toHaveLength(1)
  expect(reads.filter(method => method === 'git.history')).toHaveLength(1)
})

it('retains the last graph on a transient status failure and ignores an older in-flight result after a newer revision', async () => {
  const { rpc, sent, frame, update } = testGraph()
  await update()
  const refreshStatus = () => {
    useCore.setState(s => ({ gitRevision: s.gitRevision + 1 }))
    frame()
    const request = sent.findLast(frame => frame.method === 'git.status')
    if (!request) throw new Error('Missing status request')
    return request.id
  }
  const failed = refreshStatus()
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: failed, error: { code: -32000, message: 'Peer unavailable' } }))
  const stale = await update()
  expect(stale).toContain('Peer unavailable')
  expect(stale).toContain('Full commit message')
  expect(stale).toContain('Local tip')

  const earlier = refreshStatus()
  const later = refreshStatus()
  expect(later).toBeGreaterThan(earlier)
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: later, result: { ...status, changes: 2 } }))
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: earlier, result: { ...status, changes: 9 } }))
  const current = await update()
  expect(current).toContain('Uncommitted changes (2)')
  expect(current).not.toMatch(/Uncommitted changes \(9\)|Peer unavailable/)
})
