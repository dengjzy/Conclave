import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MAX_WORKSPACE_PANES, PaneKind, paneLeaves, type PaneLeaf, type PaneTree, type WorkspaceTabState } from '@conclave/protocol'
import { openTerminal, perform, useCore } from '../core-store'
import { t } from '../i18n'
import { closePane, equalPanes, initialPanes, replacePane, swapPane } from '../pane-layout'
import type { WorkTab } from '../workspace-tabs'
import { ConversationView } from './ConversationView'
import { WorkspaceTerminal } from './TerminalPanel'
import { WorkspaceStoryboard } from './WorkspaceStoryboard'
import { MatterDeliveryPanel } from './MatterDeliveryPanel'
import { WorkspaceToolkits } from './WorkspaceToolkits'
import { RoomMembers, RoomTranscript, WorkspaceRoom, paneText as tr, useWorkspacePeers } from './WorkspacePeerRoom'
import { PostTestReview, usePostTestReview } from './PostTestReview'
import './workspace-canvas.css'

const titles: Record<PaneKind, [string, string]> = {
  room: ['主窗格', 'Main pane'], conversation: ['会话', 'Conversation'], peers: ['成员消息', 'Member messages'],
  terminal: ['节点终端', 'Node terminal'], context: ['来源', 'Source'], review: ['Diff 与测试', 'Diff & tests'],
  media: ['分镜与素材', 'Media & storyboard'], tools: ['应用与工具包', 'Apps & toolkits'], delivery: ['交付', 'Delivery']
}
const title = (kind: PaneKind) => tr(...titles[kind])
const inspectorKinds = ['context', 'review', 'media', 'tools', 'delivery'] as const

export function WorkspaceCanvas({ tab, spaceId, children }: { tab: WorkTab; spaceId: string; children: ReactNode }) {
  const tabId = tab.kind === 'conversation' ? tab.workspaceId ?? tab.id : tab.id
  const chat = useCore(s => tab.kind === 'conversation' ? s.conversations[tab.id] : undefined)
  const matterId = tab.kind === 'draft' ? tab.matter?.id : tab.kind === 'matter' ? tab.id : tab.kind === 'conversation' ? tab.matterId : undefined
  const matter = useCore(s => s.matters.find(m => m.id === matterId && m.spaceId === spaceId))
  const recipe = tab.kind === 'draft' ? tab.matter?.recipe : null
  const recipeId = recipe?.id ?? (tab.kind === 'conversation' ? tab.recipeId : undefined)
  const initial = () => ({ revision: 0, state: initialPanes(matter?.kind === 'topic', recipe?.preferredLayout ?? 'room') })
  const [saved, setSaved] = useState(initial)
  const firstLayout = useRef(saved.state)
  const [ready, setReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [members, setMembers] = useState(false)
  const [adding, setAdding] = useState(false)
  const [menu, setMenu] = useState('')
  const [selected, select] = useState('room')
  const [appendUtility, setAppendUtility] = useState(false)
  const [kind, setKind] = useState<PaneKind>('terminal')
  const [axis, setAxis] = useState<'horizontal' | 'vertical'>('horizontal')
  const [target, setTarget] = useState('')
  const [nodeId, setNodeId] = useState('local')
  const [mobileContext, setMobileContext] = useState(false)
  const rpc = useCore(s => s.rpc)
  const terminals = useCore(s => s.terminals)
  const nodes = useCore(s => s.nodes)
  const resources = useCore(s => s.resources)
  const room = useWorkspacePeers(spaceId, tabId, matterId)
  const review = usePostTestReview(chat, matterId)
  const state = saved.state
  const inspectorOpen = state.inspectorOpen ?? Boolean(matterId && tab.kind !== 'matter')
  const leaves = paneLeaves(state.tree)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  useEffect(() => {
    if (!rpc) return
    let active = true
    void rpc.call('workspace.paneState', { spaceId, tabId, initial: firstLayout.current }).then(result => {
      if (active) { if (result) setSaved(result); setReady(true) }
    }).catch(() => { if (active) setReady(false) })
    return () => { active = false }
  }, [rpc, spaceId, tabId])
  useEffect(() => {
    if (rpc?.features.includes('workspace-toolkits')) void perform(client => client.call('toolkits.activate', { spaceId, tabId, matterId, recipeId, conversationId: chat?.id }))
  }, [rpc, spaceId, tabId, matterId, recipeId, chat?.id])
  useEffect(() => {
    const summon = () => { setMembers(value => !value); setAdding(false) }
    window.addEventListener('conclave-room-summon', summon)
    return () => window.removeEventListener('conclave-room-summon', summon)
  }, [])
  async function persist(next: WorkspaceTabState) {
    if (!ready || saving || !rpc) return
    setSaving(true)
    try {
      const result = await rpc.call('workspace.savePanes', { spaceId, tabId, revision: saved.revision, state: next })
      if (live.current) setSaved(result)
    } catch (error) {
      useCore.setState({ error: error instanceof Error ? error.message : String(error) })
      const latest = await perform(client => client.call('workspace.paneState', { spaceId, tabId }))
      if (live.current && latest) setSaved(latest)
    } finally { if (live.current) setSaving(false) }
  }
  useEffect(() => {
    if (!review || !ready || saving || !review.folders.some(folder => folder.files.length) || state.seenCheckAt === review.check.at) return
    void persist({ ...state, inspector: 'review', inspectorOpen: true, seenCheckAt: review.check.at })
  }, [ready, saving, review?.check.at, state.seenCheckAt])
  function add(anchor: string, direction: typeof axis, utility = false) {
    setAppendUtility(utility)
    select(anchor); setAxis(direction); setAdding(true); setMembers(false); setMenu('')
  }
  async function attach() {
    if (saving || !ready || leaves.length >= MAX_WORKSPACE_PANES) return
    let targetId = target
    if (kind === 'terminal' && !targetId) {
      const terminal = await openTerminal(undefined, nodeId, false)
      if (!terminal || !live.current) return
      targetId = terminal.id
    }
    if (kind === 'conversation' && !targetId) return
    const leaf: PaneLeaf = { type: 'pane', id: crypto.randomUUID(), kind, ...(targetId ? { target: targetId } : {}) }
    const anchor = leaves.some(p => p.id === selected) ? selected : leaves[0]?.id
    if (!anchor) return
    const tree = state.tree
    const nextTree: PaneTree = appendUtility && tree.type === 'split' && tree.first.type === 'pane' && tree.first.kind === 'room'
      ? { ...tree, second: { type: 'split', axis, ratio: 0.5, first: leaf,
        second: tree.second.type === 'split' ? { ...tree.second, axis: axis === 'vertical' ? 'horizontal' : 'vertical' } : tree.second } }
      : replacePane(tree, anchor, first => ({ type: 'split', axis, ratio: 0.5, first, second: leaf }))
    await persist({ ...state, mode: 'tiled', focused: null, tree: nextTree })
    setAdding(false); select(leaf.id); setTarget('')
  }
  const toolProps = { spaceId, tabId, matterId, recipeId, conversationId: chat?.id, agent: chat?.agent ?? (tab.kind === 'draft' ? tab.target?.agent : undefined) }
  const panel = (panelKind: PaneKind, id?: string) => {
    switch (panelKind) {
      case 'room': return children
      case 'terminal': return terminals.some(t => t.id === id) && id ? <WorkspaceTerminal id={id} autoFocus={false} /> : <p className="pane-empty">{tr('终端已结束', 'Terminal ended')}</p>
      case 'conversation': return id && room.peers.some(p => p.id === id) ? <WorkspaceRoom.Provider value={null}><ConversationView id={id} onClose={() => void persist({ ...state, focused: null, tree: closePane(state.tree, leaves.find(p => p.target === id)?.id ?? '') ?? state.tree })} /></WorkspaceRoom.Provider> : <p className="pane-empty">{tr('会话不可用', 'Session unavailable')}</p>
      case 'peers': return <RoomTranscript empty />
      case 'review': return <PostTestReview review={review} chat={chat} matterId={matterId} />
      case 'tools': return <WorkspaceToolkits {...toolProps} />
      case 'delivery': return matterId ? <MatterDeliveryPanel spaceId={spaceId} matterId={matterId} /> : <p className="pane-empty">{tr('打开事项以准备交付。', 'Open a matter to prepare a delivery.')}</p>
      case 'media': return <div className="pane-media">{matter && <WorkspaceStoryboard matter={matter} />}<WorkspaceToolkits {...toolProps} view="media" /></div>
      case 'context': return <div className="pane-source">
        <h3>{matter?.title ?? chat?.title ?? (tab.kind === 'terminal' ? title('terminal') : title('room'))}</h3>
        {matter?.externalRef && <small>{matter.externalRef.connectorId} · {matter.externalRef.externalKey}</small>}
        {(matter?.externalRef?.snapshotMarkdown || matter?.body) && <blockquote>{matter.externalRef?.snapshotMarkdown || matter.body}</blockquote>}
        {resources.filter(r => matter?.resourceIds.includes(r.id)).map(r => <div className="pane-resource" key={r.id}><strong>{r.label}</strong><code>{r.uriOrPath}</code></div>)}
        {(chat?.projectPaths ?? (tab.kind === 'draft' ? tab.paths : [])).filter(path => !resources.some(r => matter?.resourceIds.includes(r.id) && r.uriOrPath === path)).map(path => <code className="pane-project" key={path}>{path}</code>)}
        {review && (state.mode === 'room' || !leaves.some(p => p.kind === 'review')) && <PostTestReview review={review} chat={chat} matterId={matterId} />}
        </div>
    }
  }
  const render = (tree: PaneTree): ReactNode => {
    if (tree.type === 'split') {
      const template = `minmax(0, ${tree.ratio}fr) minmax(0, ${1 - tree.ratio}fr)`
      return <div className="pane-split" data-axis={tree.axis} style={tree.axis === 'horizontal' ? { gridTemplateColumns: template } : { gridTemplateRows: template }}>{render(tree.first)}{render(tree.second)}</div>
    }
    return <section className="canvas-tile" data-testid="workspace-tile" data-pane-kind={tree.kind} key={tree.id}>
      <header><strong>{title(tree.kind)}</strong><button aria-label={tr('窗格操作', 'Pane actions')} aria-expanded={menu === tree.id} onClick={() => { select(tree.id); setMenu(menu === tree.id ? '' : tree.id) }}>···</button></header>
      {menu === tree.id && <div className="pane-actions">
        <button disabled={saving || leaves.length >= MAX_WORKSPACE_PANES} onClick={() => add(tree.id, 'horizontal')}>{tr('左右分割', 'Split horizontally')}</button>
        <button disabled={saving || leaves.length >= MAX_WORKSPACE_PANES} onClick={() => add(tree.id, 'vertical')}>{tr('上下分割', 'Split vertically')}</button>
        <button disabled={saving} onClick={() => { void persist({ ...state, tree: swapPane(state.tree, tree.id) }); setMenu('') }}>{tr('交换', 'Swap')}</button>
        <button disabled={saving} onClick={() => { void persist({ ...state, focused: state.focused ? null : tree.id }); setMenu('') }}>{state.focused ? tr('还原', 'Restore') : tr('聚焦', 'Focus')}</button>
        {tree.kind !== 'room' && <button disabled={saving} onClick={() => { void persist({ ...state, focused: null, tree: closePane(state.tree, tree.id) ?? state.tree }); setMenu('') }}>{tr('关闭窗格', 'Close pane')}</button>}
      </div>}
      <div className="canvas-panel-content" data-pane={tree.kind}>{panel(tree.kind, tree.target)}</div>
    </section>
  }
  const visibleTree = leaves.find(p => p.id === state.focused) ?? state.tree
  return <WorkspaceRoom.Provider value={room}><div className="workspace-canvas" data-testid="workspace-canvas" data-mode={state.mode}>
    <header className="canvas-commandbar">
      <strong>{matter?.title ?? chat?.title ?? title(tab.kind === 'terminal' ? 'terminal' : 'room')}</strong>
      <button data-testid="room-members-open" aria-expanded={members} onClick={() => { setMembers(!members); setAdding(false) }}>@ {tr('成员', 'Members')}</button>
      <div className="canvas-layout-actions">
        <button data-testid="workspace-mode-toggle" disabled={!ready || saving} onClick={() => void persist({ ...state, mode: state.mode === 'room' ? 'tiled' : 'room' })}>{t(state.mode === 'room' ? 'SavedViews.tiled' : 'SavedViews.room')}</button>
        {state.mode === 'tiled' && <button disabled={saving} onClick={() => void persist({ ...state, focused: null, tree: equalPanes(state.tree) })}>{tr('均分', 'Equal split')}</button>}
        <button data-testid="workspace-add-pane" disabled={!ready || saving || leaves.length >= MAX_WORKSPACE_PANES} onClick={() => add(selected, 'vertical', true)}>＋ {tr('窗格', 'Pane')}</button>
        {state.mode === 'room' && <button data-testid="workspace-toggle-inspector" aria-pressed={inspectorOpen} onClick={() => {
          if (window.matchMedia('(max-width: 900px)').matches) { if (!inspectorOpen) void persist({ ...state, inspectorOpen: true }); setMobileContext(v => !v) } else void persist({ ...state, inspectorOpen: !inspectorOpen })
        }}>{tr('详情栏', 'Details')}</button>}
      </div>
    </header>
    {members && <RoomMembers close={() => setMembers(false)} />}
    {adding && <form className="pane-add" onSubmit={e => { e.preventDefault(); void attach() }}>
      <select aria-label={tr('窗格类型', 'Pane type')} data-testid="workspace-pane-kind" value={kind} onChange={e => { setKind(PaneKind.parse(e.target.value)); setTarget('') }}>{PaneKind.options.filter(k => k !== 'room').map(k => <option key={k} value={k}>{title(k)}</option>)}</select>
      <select aria-label={tr('分割方向', 'Split direction')} value={axis} onChange={e => setAxis(e.target.value === 'vertical' ? 'vertical' : 'horizontal')}><option value="horizontal">{tr('左右', 'Side by side')}</option><option value="vertical">{tr('上下', 'Stacked')}</option></select>
      {kind === 'conversation' && <select required aria-label={title('conversation')} value={target} onChange={e => setTarget(e.target.value)}><option value="">{tr('选择会话', 'Select a session')}</option>{room.peers.filter(p => p.id !== chat?.id && !leaves.some(l => l.target === p.id)).map(p => <option key={p.id} value={p.id}>{p.title} · {p.agent} · {p.nodeId ?? 'local'}</option>)}</select>}
      {kind === 'terminal' && <><select aria-label={title('terminal')} value={target} onChange={e => setTarget(e.target.value)}><option value="">{tr('新建终端', 'New terminal')}</option>{terminals.filter(t => t.id !== tab.id && !leaves.some(l => l.target === t.id)).map(t => <option key={t.id} value={t.id}>{t.title} · {t.nodeId ?? 'local'}</option>)}</select>
        {!target && <select aria-label={tr('节点', 'Node')} value={nodeId} onChange={e => setNodeId(e.target.value)}>{nodes.filter(n => n.id === 'local' || (n.status === 'online' && n.transport.kind === 'core' && (!n.allowedSpaces || n.allowedSpaces.includes(spaceId)))).map(n => <option key={n.id} value={n.id}>{n.label}</option>)}</select>}</>}
      <button className="button" data-testid="workspace-pane-add-confirm" disabled={saving}>{tr('添加', 'Add')}</button><button type="button" className="link-button" onClick={() => setAdding(false)}>{tr('取消', 'Cancel')}</button>
    </form>}
    {state.mode === 'tiled' ? <div className="canvas-tiles">{render(visibleTree)}</div> :
      <div className="canvas-room" data-mobile-context={mobileContext || undefined}>
        <section className="canvas-primary">{children}</section>
        {inspectorOpen && <aside className="canvas-inspector">
          <nav>{inspectorKinds.filter(k => k !== 'delivery' || matterId).map(k => <button key={k} data-testid={`workspace-inspector-${k}`} aria-pressed={state.inspector === k} disabled={!ready || saving} onClick={() => void persist({ ...state, inspector: k })}>{title(k)}</button>)}</nav>
          <div className="canvas-panel-content">{panel(state.inspector)}</div>
        </aside>}
      </div>}
  </div></WorkspaceRoom.Provider>
}
