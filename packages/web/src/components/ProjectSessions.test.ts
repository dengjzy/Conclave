import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Node, type ExternalSession } from '@conclave/protocol'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'

const local = Node.parse({ ...node, id: 'local' })
const peer = Node.parse({ ...node, transport: { kind: 'core', url: 'http://127.0.0.1:4444' } })

function session(sessionId: string, cwd = '/projects/atlas', patch: Partial<ExternalSession> = {}): ExternalSession {
  return { agent: 'claude', sessionId, cwd, title: `Session ${sessionId}`, firstPrompt: 'Summarize notes', startedAt: 1, updatedAt: 1, status: 'new', problem: null, conversationId: null, ...patch }
}

function imported(n: number) {
  return { ...chat, id: id(n), sessionId: null }
}

const effects: { deps?: readonly unknown[]; cleanup?: () => void }[] = []
const pendingEffects: (() => void)[] = []
let effectIndex = 0

const react = await import('react')
const captureEffect: typeof react.useEffect = (setup, deps) => {
  const index = effectIndex++
  const prior = effects[index]
  if (prior?.deps && deps?.length === prior.deps.length && deps.every((dep, i) => Object.is(dep, prior.deps?.[i]))) return
  pendingEffects.push(() => {
    prior?.cleanup?.()
    effects[index] = { deps, cleanup: setup() || undefined }
  })
}
vi.doMock('react', () => ({ ...react, useEffect: captureEffect }))
const { isTempOrMissingFolder, ProjectSessions } = await import('./ProjectSessions')

beforeEach(seedSpace)
afterEach(() => {
  for (const effect of effects.splice(0)) effect.cleanup?.()
})

function view(target = peer) {
  beginRender()
  effectIndex = 0
  const html = render(ProjectSessions, { node: target })
  for (const run of pendingEffects.splice(0)) run()
  return html
}

async function scanned(sessions: ExternalSession[], target = peer) {
  const client = wire(['core-node-federation'])
  view(target)
  expect(client.sent).toContainEqual(expect.objectContaining({ method: 'sessionImports.list', params: {
    spaceId: space.id, ...(target.id === 'local' ? {} : { nodeId: target.id })
  } }))
  client.respond('sessionImports.list', { sessions })
  await vi.waitFor(() => expect(view(target)).toContain('data-testid="project-session-folder"'))
  return client
}

function click(testId: string) {
  const preventDefault = vi.fn()
  const stopPropagation = vi.fn()
  dispatch(control('button', 'data-testid', testId), 'onClick', { preventDefault, stopPropagation })
  return { preventDefault, stopPropagation }
}

function change(props: Record<string, unknown>, target: { checked: boolean } | { value: string }) {
  dispatch(props, 'onChange', { target })
}

function displayedFolders() {
  return controls().filter(({ type, props }) => type === 'strong' && props.className === 'mono').map(({ props }) => props.title)
}

it('recognizes missing, scratch, worktree, and temporary folders without hiding regular projects', () => {
  const valid = session('valid')
  const missing = session('missing', valid.cwd, { problem: 'missing-cwd' })
  expect(isTempOrMissingFolder(valid.cwd, [missing, { ...missing, sessionId: 'other' }])).toBe(true)
  expect(isTempOrMissingFolder(valid.cwd, [missing, valid])).toBe(false)
  expect(isTempOrMissingFolder(valid.cwd, [])).toBe(false)
  for (const path of ['/repo/scratch/wt-line', '/home/me/.gemini/antigravity/brain/task', '/repo/.conclave/worktrees/line', '/tmp/sandbox', '/private/var/folders/test', 'C:\\Users\\me\\AppData\\Local\\TEMP\\test']) {
    expect(isTempOrMissingFolder(path, [{ ...valid, cwd: path }])).toBe(true)
  }
  for (const path of ['/home/me/project', '/var/folders-docs', '/src/attempt', '/repo/scratch/wt', 'C:\\Users\\me\\Documents\\Template']) {
    expect(isTempOrMissingFolder(path, [{ ...valid, cwd: path }])).toBe(false)
  }
})

it('imports all eligible sessions in one folder with one RPC, updates Lines and rescans', async () => {
  const client = await scanned([
    session('one'), session('two', '/projects/atlas', { agent: 'codex' }),
    session('existing', '/projects/atlas', { status: 'updated', conversationId: chat.id }),
    session('missing', '/projects/atlas', { problem: 'missing-cwd' }), session('outside', '/projects/outside')
  ])
  expect(control('button', 'data-testid', 'project-folder-import-all').children).toBe('Import all (2)')
  const event = click('project-folder-import-all')
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(event.stopPropagation).toHaveBeenCalledOnce()
  expect(client.sent.filter(frame => frame.method === 'sessionImports.import').map(frame => frame.params)).toEqual([{
    spaceId: space.id, nodeId: peer.id, sessions: [{ agent: 'claude', sessionId: 'one' }, { agent: 'codex', sessionId: 'two' }]
  }])
  expect(view()).toContain('Importing…')
  const conversations = [imported(11), { ...imported(12), agent: 'codex' }]
  client.respond('sessionImports.import', { conversations })
  await vi.waitFor(() => expect(view()).toContain('Imported 2 session(s)'))
  expect(useCore.getState().conversations).toEqual({ [chat.id]: chat, [id(11)]: conversations[0], [id(12)]: conversations[1] })
  expect(controls().filter(({ props }) => props['data-status'] === 'imported')).toHaveLength(2)
  expect(client.sent.filter(frame => frame.method === 'sessionImports.list')).toHaveLength(2)
  expect(useCore.getState().selectedConversationId).toBeNull()
})

it('selects visible unimported sessions, preserves hidden picks, and imports across folders', async () => {
  const client = await scanned([
    session('shared'), session('extra'), session('shared', '/projects/birch', { agent: 'codex', title: 'Birch notes' }),
    session('done', '/projects/birch', { status: 'imported', conversationId: chat.id }),
    session('missing', '/projects/gone', { problem: 'missing-cwd' }), session('temporary', '/tmp/repo')
  ])
  change(control('input', 'type', 'search'), { value: 'atlas' })
  view()
  expect(control('button', 'data-testid', 'project-sessions-select-all').children).toBe('Select all (2)')
  click('project-sessions-select-all')
  expect(view()).toContain('2 selected')
  const extra = control('input', 'aria-label', 'Select Session extra')
  expect(extra.checked).toBe(true)
  change(extra, { checked: false })
  view()
  change(control('input', 'type', 'search'), { value: 'Birch notes' })
  expect(view()).toContain('1 selected')
  change(control('input', 'aria-label', 'Select Birch notes'), { checked: true })
  expect(view()).toContain('Import selected (2)')
  click('project-sessions-import-selected')
  expect(client.sent.filter(frame => frame.method === 'sessionImports.import').map(frame => frame.params.sessions)).toEqual([
    [{ agent: 'claude', sessionId: 'shared' }, { agent: 'codex', sessionId: 'shared' }]
  ])
  client.respond('sessionImports.import', { conversations: [imported(21), { ...imported(22), agent: 'codex' }] })
  await vi.waitFor(() => expect(view()).not.toContain('data-testid="project-sessions-import-selected"'))
  expect(view()).toContain('Imported 2 session(s)')
  change(control('input', 'type', 'search'), { value: '' })
  view()
  expect(control('button', 'data-testid', 'project-sessions-select-all').children).toBe('Select all (2)')
})

it('chunks a large selection at the protocol limit', async () => {
  const sessions = Array.from({ length: 101 }, (_, index) => session(`external-${index}`))
  const client = await scanned(sessions, local)
  click('project-sessions-select-all')
  view(local)
  click('project-sessions-import-selected')
  const calls = () => client.sent.filter(frame => frame.method === 'sessionImports.import').map(frame => frame.params)
  expect(calls()).toEqual([{ spaceId: space.id, sessions: sessions.slice(0, 100).map(({ agent, sessionId }) => ({ agent, sessionId })) }])
  expect(control('button', 'data-testid', 'project-sessions-import-selected').children).toBe('Import selected (101)')
  client.respond('sessionImports.import', { conversations: sessions.slice(0, 100).map((_, index) => imported(100 + index)) })
  await vi.waitFor(() => expect(calls()).toHaveLength(2))
  expect(calls()[1]).toEqual({ spaceId: space.id, sessions: [{ agent: 'claude', sessionId: 'external-100' }] })
  client.respond('sessionImports.import', { conversations: [imported(200)] })
  await vi.waitFor(() => expect(view(local)).toContain('Imported 101 session(s)'))
  expect(Object.keys(useCore.getState().conversations)).toHaveLength(102)
})

it('keeps unprocessed sessions selected if a later chunk fails', async () => {
  const sessions = Array.from({ length: 101 }, (_, index) => session(`external-${index}`))
  const client = await scanned(sessions)
  click('project-sessions-select-all')
  view()
  click('project-sessions-import-selected')
  client.respond('sessionImports.import', { conversations: sessions.slice(0, 100).map((_, index) => imported(100 + index)) })
  const importCalls = () => client.sent.filter(frame => frame.method === 'sessionImports.import')
  await vi.waitFor(() => expect(importCalls()).toHaveLength(2))
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: importCalls().at(-1)?.id, error: { code: -32603, message: 'Next batch failed' } }))
  await vi.waitFor(() => expect(view()).toContain('Imported 100 session(s)'))
  expect(view()).toContain('Import selected (1)')
  expect(control('input', 'aria-label', 'Select Session external-100').checked).toBe(true)
  expect(useCore.getState().error).toBe('Next batch failed')
  expect(Object.keys(useCore.getState().conversations)).toHaveLength(101)
})

it('pins and unpins a remote folder without removing its local counterpart, and opens a targeted draft', async () => {
  const cwd = '/projects/atlas'
  const current = { ...space, projectPaths: [cwd] }
  useCore.setState({ spaces: [current], nodes: [peer] })
  const client = await scanned([session('one', cwd)])
  expect(control('button', 'data-testid', 'project-folder-pin')['aria-pressed']).toBe(false)
  click('project-folder-pin')
  const localProject = { nodeId: 'local', path: cwd }
  const remoteProject = { nodeId: peer.id, path: cwd }
  const pinned = { ...current, projects: [localProject, remoteProject] }
  const lastSave = () => client.sent.findLast(frame => frame.method === 'workbenchesV2.save')?.params
  expect(lastSave()).toMatchObject({ id: space.id, projectPaths: [cwd], projects: pinned.projects })
  client.respond('workbenchesV2.save', pinned)
  await vi.waitFor(() => expect(view()).toContain('aria-pressed="true">Pinned'))
  click('project-folder-pin')
  expect(lastSave()).toMatchObject({ projectPaths: [cwd], projects: [localProject] })
  client.respond('workbenchesV2.save', { ...pinned, projects: [localProject] })
  await vi.waitFor(() => expect(view()).toContain('aria-pressed="false">Pin to sidebar'))
  click('project-folder-new-line')
  expect(useCore.getState()).toMatchObject({ section: 'conversations', conversationDraft: true,
    conversationDraftProjects: { paths: [cwd] }, conversationDraftFrom: null, conversationDraftTarget: { nodeId: peer.id } })
})

it('keeps the local projectPaths mirror in sync when toggling a pin', async () => {
  const entry = session('one')
  const client = await scanned([entry], local)
  click('project-folder-pin')
  const lastSave = () => client.sent.findLast(frame => frame.method === 'workbenchesV2.save')?.params
  const patch = { projectPaths: [entry.cwd], projects: [{ nodeId: 'local', path: entry.cwd }] }
  expect(lastSave()).toMatchObject(patch)
  client.respond('workbenchesV2.save', { ...space, ...patch })
  await vi.waitFor(() => expect(view(local)).toContain('aria-pressed="true">Pinned'))
  click('project-folder-pin')
  expect(lastSave()).toMatchObject({ projectPaths: [], projects: [] })
  client.respond('workbenchesV2.save', space)
  await vi.waitFor(() => expect(view(local)).toContain('aria-pressed="false">Pin to sidebar'))
})

it('keeps temp folders visible by default, filters invalid folders, and sorts with path tie-breaks', async () => {
  const [atlas, birch, cedar, gone, temp] = ['/projects/atlas', '/projects/birch', '/projects/cedar', '/projects/gone', '/tmp/repo']
  await scanned([
    session('b1', birch, { updatedAt: 3 }), session('a1', atlas, { updatedAt: 6 }),
    session('c1', cedar, { updatedAt: 4 }), session('c2', cedar), session('c3', cedar),
    session('b2', birch, { problem: 'missing-cwd' }), session('a2', atlas),
    session('m1', gone, { problem: 'missing-cwd' }), session('t1', temp, { updatedAt: 8 })
  ])
  expect(view()).toContain('<span class="node-badge">Temporary folder</span>')
  expect(displayedFolders()).toEqual([temp, atlas, cedar, birch, gone])
  expect(controls().filter(({ props }) => props['data-testid'] === 'project-folder-new-line')).toHaveLength(4)
  const hide = control('input', 'aria-label', 'Hide temp / missing folders')
  expect(hide.checked).toBe(false)
  change(hide, { checked: true })
  view()
  expect(displayedFolders()).toEqual([atlas, cedar, birch])
  change(control('select', 'aria-label', 'Sort folders'), { value: 'count' })
  view()
  expect(displayedFolders()).toEqual([cedar, atlas, birch])
  change(control('select', 'aria-label', 'Sort folders'), { value: 'name' })
  view()
  expect(displayedFolders()).toEqual([atlas, birch, cedar])
  change(control('input', 'type', 'search'), { value: 'Session b2' })
  view()
  expect(displayedFolders()).toEqual([birch])
})
