import { useEffect, useRef, useState, type ReactNode } from 'react'
import { type Matter, MatterInput } from '@conclave/protocol'
import { activeSpaceSnapshot, dismissError, openNewConversationDraft, perform, refreshSpace, selectMatter, setNewMatterOpen, setSettingsOpen, useActiveSpace, useCore } from '../core-store'
import { activeMatterRun, matterStages, runStatusText, visibleMatters } from '../matter-board'
import { t } from '../i18n'
import { CloseIcon, PlusIcon } from './icons'

export function SpaceFormDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const error = useCore(s => s.error)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="modal space-form" onCancel={close} aria-label={title}>
    <header><h2>{title}</h2><button className="icon-button" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button></header>
    {children}
    {error && <p role="alert">{error}</p>}
  </dialog>
}

export function NewMatterDialog() {
  const { space } = useActiveSpace()
  const [title, setTitle] = useState('')
  const [stage, setStage] = useState(space.stages[0]?.key ?? 'open')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (busy) return
    setBusy(true)
    const created = await perform(rpc => rpc.call('matters.save', MatterInput.parse({
      title, stage, spaceId: space.id, resourceIds: space.resourceIds,
      customFields: Object.fromEntries(space.fields.filter(field => field.default !== undefined).map(field => [field.key, field.default]))
    })))
    setBusy(false)
    if (!created || activeSpaceSnapshot().space.id !== space.id) return
    await refreshSpace()
    if (activeSpaceSnapshot().space.id === space.id) selectMatter(created.id)
  }
  return <SpaceFormDialog title={t('Matter.new')} close={() => setNewMatterOpen(false)}>
    <form onSubmit={event => { event.preventDefault(); void create() }}>
      <label>{t('Matter.title')}<input data-testid="matter-title" autoFocus required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>{t('Matter.stage')}<select value={stage} onChange={event => setStage(event.target.value)}>
        {matterStages(space, []).map(row => <option key={row.key} value={row.key}>{row.title}</option>)}
      </select></label>
      <footer><button className="button primary" data-testid="create-matter" disabled={!title.trim() || busy}>{t('Matter.create')}</button></footer>
    </form>
  </SpaceFormDialog>
}

function MatterRow({ matter }: { matter: Matter }) {
  const runs = useCore(s => s.runs)
  const selected = useCore(s => s.selectedMatterId)
  const active = activeMatterRun(runs, matter)
  return <button data-sidebar-destination className="matter-row" type="button" aria-current={selected === matter.id || undefined} onClick={() => selectMatter(matter.id)}>
    <span>{matter.title}</span>
    {active && <small className="run-status" data-status={active.status}>{runStatusText(active.status)}</small>}
  </button>
}

export function SidebarMatters() {
  const { space } = useActiveSpace()
  const matters = useCore(s => s.matters)
  const [filter, setFilter] = useState('')
  return <section className="sidebar-matters" aria-label={t('Matter.matters')}>
    <header><button data-sidebar-destination className="matter-board-link" onClick={() => selectMatter(null)}>{t('Matter.matters')}</button>
      <select aria-label={t('Matter.filter')} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="">{t('Matter.allStages')}</option>
        {matterStages(space, matters).map(stage => <option key={stage.key} value={stage.key}>{stage.title}</option>)}
      </select>
      <button className="icon-button" data-sidebar-destination data-testid="new-matter" aria-label={t('Matter.new')} onClick={() => { dismissError(); setNewMatterOpen(true) }}><PlusIcon /></button>
    </header>
    {visibleMatters(matters, space.id, filter || undefined).map(row => <MatterRow key={row.id} matter={row} />)}
  </section>
}

export function MatterBoard() {
  const { space } = useActiveSpace()
  const matters = useCore(s => s.matters)
  const nodes = useCore(s => s.nodes)
  const leases = useCore(s => s.leases)
  const visible = visibleMatters(matters, space.id)
  const stages = matterStages(space, visible)
  return <section className="matter-board" data-testid="matter-board">
    <header className="matter-page-header"><h1>{space.name}</h1><div className="toolbar">
      <button className="button" data-testid="conversation-new" onClick={() => openNewConversationDraft()}>{t('ConversationDraft.newConversation')}</button>
      <button className="button primary" onClick={() => setNewMatterOpen(true)}><PlusIcon />{t('Matter.new')}</button>
    </div></header>
    <div className="node-health">{nodes.map(node => <button key={node.id} onClick={() => setSettingsOpen(true, 'nodes')} className="node-status" data-status={node.status}>
      {node.label} · {t(`Matter.node${node.status}`)}
    </button>)}{leases.filter(lease => lease.status !== 'released').length > 0 && <span>{t('Matter.activeLeases')} {leases.filter(lease => lease.status !== 'released').length}</span>}</div>
    <div className="matter-columns">{stages.map(stage => {
      const rows = visible.filter(row => row.stage === stage.key)
      return <section key={stage.key}><header><h2>{stage.title}</h2><small>{rows.length}</small></header>
        {rows.map(row => <MatterRow key={row.id} matter={row} />)}
      </section>
    })}</div>
  </section>
}
