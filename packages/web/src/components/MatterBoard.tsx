import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { type Matter, type WorkRun, MatterInput, defaultMatterKind, workflowHostNodes } from '@conclave/protocol'
import {
  activeSpaceSnapshot, dismissError, openWorkspaceDrawer, openNewConversationDraft, perform, refreshSpace,
  selectMatter, setNewMatterOpen, useActiveSpace, useCore
} from '../core-store'
import { timeAgo } from '../conversation-state'
import { setPreference, usePreferences } from '../preferences'
import {
  activeMatterRun, finishedRun, matterStages, normalizeMatterStage, pendingGate, runStatusText, visibleMatters
} from '../matter-board'
import { t } from '../i18n'
import { CloseIcon, PlusIcon } from './icons'
import { RunGateAction } from './RunGateAction'
import { Segmented } from './SettingsControls'

export function SpaceFormDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const error = useCore((s) => s.error)
  useEffect(() => { dialog.current?.showModal() }, [])
  return (
    <dialog ref={dialog} className="modal space-form" onCancel={close} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button className="icon-button" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
      </header>
      {children}
      {error && <p className="space-form-error" role="alert">{error}</p>}
    </dialog>
  )
}

export function NewMatterDialog() {
  const { space } = useActiveSpace()
  const suggestedTitle = useCore(s => s.matterDraftTitle)
  const [title, setTitle] = useState(suggestedTitle)
  const [body, setBody] = useState('')
  const [stage, setStage] = useState(space.stages[0]?.key ?? 'open')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (busy) return
    setBusy(true)
    const created = await perform((rpc) => rpc.call('matters.save', MatterInput.parse({
      title,
      body,
      stage,
      spaceId: space.id,
      resourceIds: space.resourceIds,
      kind: defaultMatterKind(space.templateId),
      customFields: Object.fromEntries(space.fields.filter((field) => field.default !== undefined).map((field) => [field.key, field.default]))
    })))
    setBusy(false)
    if (!created || activeSpaceSnapshot().space.id !== space.id) return
    await refreshSpace()
    if (activeSpaceSnapshot().space.id === space.id) selectMatter(created.id)
  }
  return (
    <SpaceFormDialog title={t('Matter.new')} close={() => setNewMatterOpen(false)}>
      <form onSubmit={(event) => { event.preventDefault(); void create() }}>
        <label>{t('Matter.title')}<input data-testid="matter-title" autoFocus required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>{t('Matter.stage')}<select value={stage} onChange={(event) => setStage(event.target.value)}>
          {matterStages(space, []).map((row) => <option key={row.key} value={row.key}>{row.title}</option>)}
        </select></label>
        <label>{t('Matter.body')}<textarea rows={3} value={body} onChange={(event) => setBody(event.target.value)} /></label>
        <footer>
          <button type="button" className="button ghost" disabled={busy} onClick={() => setNewMatterOpen(false)}>{t('ConfirmDialog.cancel')}</button>
          <button className="button primary" data-testid="create-matter" disabled={!title.trim() || busy}>{t('Matter.create')}</button>
        </footer>
      </form>
    </SpaceFormDialog>
  )
}

function MatterSidebarRow({ matter }: { matter: Matter }) {
  const runs = useCore((s) => s.runs)
  const selected = useCore((s) => s.selectedMatterId)
  const active = activeMatterRun(runs, matter)
  return (
    <button data-sidebar-destination className="matter-row" type="button" aria-current={selected === matter.id || undefined} onClick={() => selectMatter(matter.id)}>
      <span className="matter-row-title">{matter.title}</span>
      {active && <small className="run-status" data-status={active.status}>{runStatusText(active.status)}</small>}
    </button>
  )
}

function MatterCard({ matter, runs, stageTitle }: { matter: Matter; runs: WorkRun[]; stageTitle?: string }) {
  const { space } = useActiveSpace()
  const resources = useCore((s) => s.resources)
  const nodes = useCore((s) => s.nodes)
  const fieldTags = space.fields
    .map(field => matter.customFields[field.key])
    .filter((entry): entry is string => Boolean(entry?.trim()))
    .slice(0, 2)
  const attached = resources.filter(row => matter.resourceIds.includes(row.id))
  const hosts = [...new Set(runs.flatMap(run => workflowHostNodes(run.workflowSnapshot)))]
  return (
    <article className="matter-card" data-running={runs.length > 0 || undefined}>
      <button type="button" className="matter-row matter-card-title" onClick={() => selectMatter(matter.id)}>
        {matter.title}
      </button>
      {matter.body && <p className="matter-card-body">{matter.body}</p>}
      {runs.map(run => pendingGate(run) ? <RunGateAction key={run.id} run={run} /> : (
        <small key={run.id} className="run-status" data-status={run.status}>{runStatusText(run.status)}</small>
      ))}
      <div className="matter-card-meta">
        {hosts.map(id => {
          const node = nodes.find(row => row.id === id)
          const transport = node?.transport.kind
          return <span className="matter-tag matter-host" key={id}>
            {transport && transport !== 'local' ? transport.toUpperCase() + ' · ' : ''}{node?.label ?? id}
          </span>
        })}
        {stageTitle && <span className="matter-tag">{stageTitle}</span>}
        {fieldTags.map((tag, idx) => <span className="matter-tag" key={idx}>{tag}</span>)}
        {attached.slice(0, 1).map(res => <span className="matter-tag" key={res.id}>
          {res.label}{attached.length > 1 ? ` +${attached.length - 1}` : ''}
        </span>)}
        {matter.updatedAt > 1_000_000 && <span className="matter-time">{timeAgo(matter.updatedAt, Date.now())}</span>}
      </div>
    </article>
  )
}

export function SidebarMatters() {
  const { space } = useActiveSpace()
  const matters = useCore((s) => s.matters)
  const selectedMatterId = useCore((s) => s.selectedMatterId)
  const section = useCore((s) => s.section)
  const draft = useCore((s) => s.conversationDraft)
  const [filter, setFilter] = useState('')
  const items = visibleMatters(matters, space.id, filter || undefined, space)
  return (
    <section className="sidebar-matters" aria-label={t('Matter.matters')}>
      <header>
        <button
          data-sidebar-destination
          className="matter-board-link"
          aria-current={!selectedMatterId && !draft && section === 'matters' ? 'page' : undefined}
          onClick={() => selectMatter(null)}
        >
          {t('Matter.matters')}
          <small className="sidebar-matters-count">{items.length}</small>
        </button>
        <select aria-label={t('Matter.filter')} value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="">{t('Matter.allStages')}</option>
          {matterStages(space, matters).map((stage) => <option key={stage.key} value={stage.key}>{stage.title}</option>)}
        </select>
        <button className="icon-button" data-sidebar-destination data-testid="new-matter" aria-label={t('Matter.new')} onClick={() => { dismissError(); setNewMatterOpen(true) }}><PlusIcon /></button>
      </header>
      <div className="sidebar-matters-list">
        {items.map((row) => <MatterSidebarRow key={row.id} matter={row} />)}
      </div>
    </section>
  )
}

type BoardFilter = 'active' | 'approvals' | 'cancelled'

export function MatterBoard() {
  const { space } = useActiveSpace()
  const matters = useCore(s => s.matters)
  const runs = useCore(s => s.runs)
  const viewMode = usePreferences(s => s.matterView)
  const viewLabelId = useId()
  const [filter, setFilter] = useState<BoardFilter>('active')
  const [stageFilter, setStageFilter] = useState('')
  const active = visibleMatters(matters, space.id)
  const cancelled = visibleMatters(matters, space.id, 'abandoned', space)
  const byMatter = new Map<string, WorkRun[]>()
  for (const run of runs) {
    if (run.spaceId !== space.id || !run.matterId || finishedRun(run.status)) continue
    const group = byMatter.get(run.matterId)
    if (group) group.push(run)
    else byMatter.set(run.matterId, [run])
  }
  const approvals = active.filter(matter => byMatter.get(matter.id)?.some(pendingGate))
  const rows = { active, approvals, cancelled }[filter]
  const stages = matterStages(space, rows, filter === 'cancelled')
    .filter(stage => filter === 'cancelled' ? stage.key === 'abandoned' : stage.key !== 'abandoned')
  const stage = stages.some(row => row.key === stageFilter) ? stageFilter : ''
  const visible = rows.filter(matter => !stage || normalizeMatterStage(space, matter.stage) === stage)
  const renderCard = (matter: Matter, stageTitle?: string) => (
    <MatterCard key={matter.id} matter={matter} runs={byMatter.get(matter.id) ?? []} stageTitle={stageTitle} />
  )

  return (
    <section className="matter-board" aria-label={space.name} data-testid="matter-board">
      <header className="matter-page-header">
        <h1>{t('Matter.all')}</h1>
        <div className="matter-filters" role="group" aria-label={t('Matter.matters')}>
          {([
            ['active', t('Matter.activeCount', { count: active.length })],
            ['approvals', t('Matter.approvalCount', { count: approvals.length })],
            ['cancelled', t('Matter.showCancelled', { count: cancelled.length })]
          ] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={filter === value}
              onClick={() => { setFilter(value); setStageFilter('') }}>{label}</button>
          ))}
        </div>
        <span id={viewLabelId} hidden>{t('Matter.viewMode')}</span>
        <Segmented labelId={viewLabelId} value={viewMode}
          options={[{ value: 'board', label: t('Matter.viewBoard') }, { value: 'list', label: t('Matter.viewList') }]}
          onChange={next => setPreference('matterView', next)} />
        <select className="matter-stage-filter" aria-label={t('Matter.filter')} value={stage} onChange={event => setStageFilter(event.target.value)}>
          <option value="">{t('Matter.allStages')}</option>
          {stages.map(row => <option key={row.key} value={row.key}>{row.title}</option>)}
        </select>
        <button className="link-button board-conversation" data-testid="conversation-new" onClick={() => openNewConversationDraft()}>
          {t('ConversationDraft.newConversation')}
        </button>
      </header>

      {visible.length === 0 && (filter !== 'active' || viewMode === 'list') ? (
        <div className="matter-empty"><p>{t(filter === 'active' && !active.length ? 'Matter.emptyBoard' : 'Matter.noMatches')}</p></div>
      ) : viewMode === 'list' ? (
        <div className="matter-list-view">
          {visible.map(row => renderCard(row, stages.find(entry => entry.key === normalizeMatterStage(space, row.stage))?.title))}
        </div>
      ) : (
        <div className="matter-columns">
          {stages.filter(row => !stage || row.key === stage).map(column => {
            const cards = visible.filter(row => normalizeMatterStage(space, row.stage) === column.key)
            return (
              <section key={column.key} data-stage={column.key}>
                <header>
                  <h2>{column.title}</h2>
                  <small>{cards.length}</small>
                </header>
                <div className="matter-column-cards">
                  {cards.map(row => renderCard(row))}
                  {cards.length === 0 && <div className="matter-column-empty">{t('Matter.emptyStage')}</div>}
                </div>
              </section>
            )
          })}
        </div>
      )}
      <footer className="board-config-footer">
        <button type="button" className="link-button" data-testid="board-configure" onClick={() => openWorkspaceDrawer('workflow')}>
          {t('Workbench.configureSpace')}
        </button>
      </footer>
    </section>
  )
}
