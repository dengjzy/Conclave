import { useId, useMemo, useState } from 'react'
import {
  WORKBENCH_PUBLICATION_FIELDS, WorkbenchViewConfig, type WorkbenchLayoutKind, workbenchViewLayout, type LaunchRecipe, type Matter,
  type SavedWorkbenchView, type WorkbenchDataset, type WorkbenchViewRow, type WorkRun
} from '@conclave/protocol'
import { askConfirm } from '../confirm-dialog'
import { dismissError, openWorkspaceDrawer, selectMatter, setNewMatterOpen, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { finishedRun, matterStages, normalizeMatterStage, pendingGate } from '../matter-board'
import { usePreferences } from '../preferences'
import { selectSavedWorkbenchView, useSavedWorkbenchViews, useWorkbenchPreview, workbenchError } from '../saved-workbench-state'
import { savedViewName, workbenchLayoutLabel } from '../workbench-view-text'
import { ExternalIcon, GearIcon, PlusIcon, SearchIcon } from './icons'
import { MatterBoard } from './MatterBoard'
import { InspectorSlots, PublicationList, rowTitle, WorkbenchLayout } from './WorkbenchLayouts'
import { WorkbenchMatterDialog, type WorkbenchMatterEdit } from './WorkbenchMatterEdits'
import { WorkbenchViewEditor, type ViewDraft } from './WorkbenchViewEditor'
import './saved-workbench.css'

const FALLBACK_CONFIG: WorkbenchViewConfig = WorkbenchViewConfig.parse({
  query: { dataset: 'matters', sort: [{ field: { builtin: 'updatedAt' }, direction: 'desc' }] },
  layout: workbenchViewLayout('table'),
  slots: {
    title: { render: 'text', field: { builtin: 'title' } },
    cover: { render: 'thumbnail', field: { related: 'cover' } },
    meta: [{ render: 'stage', field: { builtin: 'stage' } }, { render: 'date', field: { builtin: 'updatedAt' } }],
    preview: [
      { render: 'text', field: { builtin: 'snapshot' } }, { render: 'text', field: { builtin: 'body' } },
      { render: 'videoPreview', field: { related: 'selectedCut' } }, { render: 'publications', field: { related: 'publications' } }
    ]
  }
})
const LAYOUTS = ['gallery', 'board', 'calendar', 'table', 'groupedList'] as const satisfies readonly WorkbenchLayoutKind[]
type Status = 'all' | 'active' | 'approvals' | 'cancelled'
type Association = '' | 'linked' | 'unlinked'
type Props = { spaceId: string; onOpenMatter: (matter: Matter, recipe?: LaunchRecipe) => void }

export function SavedWorkbench(props: Props) {
  const rpc = useCore(state => state.rpc)
  return rpc?.features.includes('workbench-saved-views') ? <SavedWorkbenchPage {...props} /> : <MatterBoard />
}

function configOf(view: SavedWorkbenchView): WorkbenchViewConfig {
  return { query: view.query, layout: view.layout, slots: view.slots, launchRecipeId: view.launchRecipeId }
}

function draftOf(view: SavedWorkbenchView): ViewDraft {
  return { source: view, name: savedViewName(view), config: configOf(view) }
}

function stringField(row: WorkbenchViewRow, key: string): string {
  const value = row.values[key]
  return typeof value === 'string' ? value : ''
}

function SavedWorkbenchPage({ spaceId, onOpenMatter }: Props) {
  const rpc = useCore(state => state.rpc)
  const { space } = useActiveSpace()
  const matters = useCore(state => state.matters)
  const runs = useCore(state => state.runs)
  const nodes = useCore(state => state.nodes)
  const selection = usePreferences(state => state.savedWorkbenchViews[spaceId])
  const registry = useSavedWorkbenchViews(spaceId)
  const active = registry.views.find(view => view.id === selection) ?? registry.views[0]
  const [requestedLayout, setRequestedLayout] = useState<WorkbenchLayoutKind>()
  const [requestedDataset, setRequestedDataset] = useState<WorkbenchDataset>()
  const [keyword, setKeyword] = useState('')
  const [stageFilter, setStageFilter] = useState('')
  const [status, setStatus] = useState<Status>('active')
  const [source, setSource] = useState('')
  const [association, setAssociation] = useState<Association>('')
  const [selectionHint, setSelectionHint] = useState<{ id: string; matterId: string | null }>()
  const [draft, setDraft] = useState<ViewDraft>()
  const [edit, setEdit] = useState<WorkbenchMatterEdit>()
  const [saveError, setSaveError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const layoutId = useId()
  const statusId = useId()
  const datasetId = useId()

  const config = useMemo(() => {
    if (draft) return draft.config
    const base = active ? configOf(active) : FALLBACK_CONFIG
    const layout = requestedLayout && requestedLayout !== base.layout.kind ? workbenchViewLayout(requestedLayout, base.layout.density) : base.layout
    const delivery = requestedDataset === 'deliveries' || !requestedDataset && base.query.dataset === 'deliveries'
    const retain = ({ field }: { field: WorkbenchViewConfig['slots']['title']['field'] }) => delivery || layout.kind === 'calendar' ||
      !('builtin' in field && WORKBENCH_PUBLICATION_FIELDS.some(key => key === field.builtin))
    const transform = layout.kind !== base.layout.kind || requestedDataset && requestedDataset !== base.query.dataset
    return {
      ...base, layout,
      query: { ...base.query, dataset: requestedDataset ?? base.query.dataset,
        filters: transform ? base.query.filters.filter(retain) : base.query.filters,
        sort: transform ? base.query.sort.filter(retain) : base.query.sort },
      slots: transform ? {
        ...base.slots, title: retain(base.slots.title) ? base.slots.title : FALLBACK_CONFIG.slots.title,
        cover: base.slots.cover ?? (layout.kind === 'gallery' ? FALLBACK_CONFIG.slots.cover : undefined),
        meta: base.slots.meta.filter(retain), preview: base.slots.preview.filter(retain)
      } : base.slots
    }
  }, [active, draft, requestedDataset, requestedLayout])
  const validConfig = useMemo(() => WorkbenchViewConfig.safeParse(config), [config])
  const preview = useWorkbenchPreview(spaceId, config, Boolean(active || draft) && validConfig.success)
  const rows = preview?.result?.rows ?? []
  const currentMatters = matters.filter(matter => matter.spaceId === spaceId)
  const matterById = new Map(currentMatters.map(matter => [matter.id, matter]))
  const byMatter = new Map<string, WorkRun[]>()
  for (const run of runs) {
    if (run.spaceId !== spaceId || !run.matterId || finishedRun(run.status)) continue
    const group = byMatter.get(run.matterId)
    if (group) group.push(run)
    else byMatter.set(run.matterId, [run])
  }
  const isCancelled = (row: WorkbenchViewRow) => stringField(row, 'builtin:stage') === 'abandoned'
  const needsApproval = (row: WorkbenchViewRow) => byMatter.get(row.matterId ?? '')?.some(pendingGate) ?? false
  const activeRows = rows.filter(row => !isCancelled(row))
  const cancelledRows = rows.filter(isCancelled)
  const approvalRows = activeRows.filter(needsApproval)
  const bucket = { all: rows, active: activeRows, approvals: approvalRows, cancelled: cancelledRows }[status]
  const stages = matterStages(space, currentMatters, status === 'all' || status === 'cancelled')
    .filter(stage => status === 'cancelled' ? stage.key === 'abandoned' : status === 'all' || stage.key !== 'abandoned')
  const effectiveStage = stages.some(stage => stage.key === stageFilter) ? stageFilter : ''
  const sources = [...new Set(rows.map(row => stringField(row, 'builtin:sourceBinding')).filter(Boolean))].sort()
  const search = keyword.trim().toLocaleLowerCase()
  const visible = bucket.filter(row => {
    if (effectiveStage && normalizeMatterStage(space, stringField(row, 'builtin:stage')) !== effectiveStage) return false
    if (!draft && search && !['title', 'externalKey'].some(key => stringField(row, `builtin:${key}`).toLocaleLowerCase().includes(search))) return false
    if (config.query.dataset === 'sources') {
      if (source && stringField(row, 'builtin:sourceBinding') !== source) return false
      if (association && (row.values['builtin:triage'] === true) !== (association === 'unlinked')) return false
    }
    return true
  })
  const focused = visible.find(row => row.id === selectionHint?.id) ??
    (selectionHint?.matterId ? visible.find(row => row.matterId === selectionHint.matterId) : undefined) ?? visible[0]
  const selectedMatter = focused ? matterById.get(focused.matterId ?? '') : undefined
  const select = (row: WorkbenchViewRow) => setSelectionHint({ id: row.id, matterId: row.matterId })
  const currentRecipe = registry.recipes.find(recipe => recipe.id === config.launchRecipeId)
  const latest = draft?.source ? registry.views.find(view => view.id === draft.source?.id) : undefined
  const outdated = Boolean(draft?.source && registry.ready && draft.source.revision !== latest?.revision)
  const publicationSlot = config.slots.preview.some(slot => slot.render === 'publications')
  const gallerySchedule = config.layout.kind === 'gallery' && publicationSlot && Boolean(selectedMatter?.publications.length)
  const saveView = async (copy: boolean) => {
    if (!rpc || !draft || busy) return
    const candidate = WorkbenchViewConfig.safeParse(draft.config)
    if (!candidate.success) { setSaveError(t('SavedViews.invalidDraft')); return }
    const current = copy ? undefined : draft.source
    const renamed = !draft.source || savedViewName(draft.source) !== draft.name.trim()
    const name = copy && !renamed ? t('SavedViews.copy', { name: draft.name.trim() }).slice(0, 100) : draft.name.trim()
    setBusy(true)
    setSaveError(undefined)
    try {
      const view = await rpc.call('savedViews.save', {
        ...candidate.data, spaceId, id: current?.id, expectedRevision: current?.revision ?? 0,
        name: current && !renamed ? current.name : name, nameEn: current && !renamed ? current.nameEn : undefined
      })
      chooseView(view.id)
      registry.refresh()
    } catch (error) { setSaveError(workbenchError(error)); registry.refresh() }
    finally { setBusy(false) }
  }
  const deleteView = async () => {
    const view = draft?.source
    if (!rpc || !view || busy || !await askConfirm({ message: t('SavedViews.confirmDelete', { name: savedViewName(view) }), danger: true })) return
    setBusy(true)
    setSaveError(undefined)
    try {
      await rpc.call('savedViews.delete', { spaceId, id: view.id, expectedRevision: view.revision })
      chooseView(registry.views.find(entry => entry.id !== view.id)?.id ?? '')
      registry.refresh()
    } catch (error) { setSaveError(workbenchError(error)); registry.refresh() }
    finally { setBusy(false) }
  }
  function chooseView(id: string) {
    selectSavedWorkbenchView(spaceId, id)
    setRequestedLayout(undefined)
    setRequestedDataset(undefined)
    setKeyword('')
    setStageFilter('')
    setSource('')
    setAssociation('')
    setDraft(undefined)
    setSaveError(undefined)
  }
  const startEditing = (next: ViewDraft) => { setDraft(next); setSaveError(undefined) }
  const capture = () => { dismissError(); setNewMatterOpen(true) }
  const selectPublication = (row: WorkbenchViewRow) => {
    const matter = matterById.get(row.matterId ?? '')
    const entry = matter?.publications.find(publication => publication.id === row.publicationId)
    if (matter && entry) { select(row); setEdit({ type: 'publication', matter, entry }) }
  }
  const mode = (kind: WorkbenchLayoutKind) => {
    if (draft) setDraft({ ...draft, config: { ...draft.config, layout: workbenchViewLayout(kind, draft.config.layout.density) } })
    else setRequestedLayout(kind)
  }
  const editable = Boolean(active || draft)
  const stageColumns = effectiveStage ? stages.filter(stage => stage.key === effectiveStage) : stages
  const snapshot = focused && stringField(focused, 'builtin:snapshot')
  const url = selectedMatter?.externalRef?.url
  const external = url && URL.parse(url)
  return <section className="matter-board saved-workbench" aria-label={space.name} data-testid="matter-board">
    <div className="workbench-page">
      <header className="workbench-heading"><h1>{t('Shell.matters')}</h1>
        <button type="button" className="button" onClick={capture}><PlusIcon />{t('SavedViews.capture')}</button>
      </header>
      <div className="workbench-views-toolbar">
        <div className="workbench-view-pills" role="group" aria-label={t('SavedViews.views')}>
          {registry.views.map(view => <button type="button" className="button" key={view.id}
            data-testid={`saved-view-${view.id}`} aria-pressed={active?.id === view.id && (!draft || Boolean(draft.source))} onClick={() => chooseView(view.id)}>
            {savedViewName(view)} <small>{view.count}</small>
          </button>)}
          <button type="button" className="button workbench-new-view" data-testid="new-saved-view" onClick={() => startEditing({ name: '', config })}>
            <PlusIcon />{t('SavedViews.new')}
          </button>
        </div>
        {editable && <div className="workbench-view-actions">
          <span id={layoutId} hidden>{t('Matter.viewMode')}</span>
          <div className="segmented" role="radiogroup" aria-labelledby={layoutId}>
            {LAYOUTS.map(kind => <button type="button" role="radio" key={kind} aria-checked={config.layout.kind === kind} data-testid={`workbench-layout-${kind}`} onClick={() => mode(kind)}>{workbenchLayoutLabel(kind)}</button>)}
          </div>
          <button type="button" className="button workbench-edit-view" data-testid="edit-saved-view" aria-pressed={Boolean(draft)} disabled={!active}
            onClick={() => { if (draft) setDraft(undefined); else if (active) startEditing({ ...draftOf(active), config }) }}><GearIcon />{t('SavedViews.edit')}</button>
        </div>}
      </div>
      {(registry.error || preview?.error) && <p className="workbench-error" role="alert">{registry.error ?? preview?.error}</p>}
      {editable ? <>
        <div className="workbench-filters">
          <span id={datasetId} hidden>{t('SavedViews.dataset')}</span>
          {!draft && <div className="segmented" role="radiogroup" aria-labelledby={datasetId}>
            {(['sources', 'matters', ...(active?.query.dataset === 'deliveries' ? ['deliveries' as const] : [])] as const).map(dataset =>
              <button key={dataset} type="button" role="radio" aria-checked={config.query.dataset === dataset} onClick={() => setRequestedDataset(dataset)}>{t(`SavedViews.${dataset}`)}</button>)}
          </div>}
          <div className="workbench-search-controls">
            <select aria-label={t('Matter.filter')} value={effectiveStage} onChange={event => setStageFilter(event.target.value)}>
              <option value="">{t('Matter.allStages')}</option>{stages.map(stage => <option value={stage.key} key={stage.key}>{stage.title}</option>)}
            </select>
            {config.query.dataset === 'sources' && <>
              <select aria-label={t('SavedViews.source')} value={source} onChange={event => setSource(event.target.value)}>
                <option value="">{t('SavedViews.allSources')}</option>{sources.map(entry => <option value={entry} key={entry}>{entry}</option>)}
              </select>
              <select aria-label={t('SavedViews.merge')} value={association} onChange={event => setAssociation(event.target.value === 'linked' || event.target.value === 'unlinked' ? event.target.value : '')}>
                <option value="">{t('SavedViews.allAssociations')}</option><option value="unlinked">{t('SavedViews.needsLink')}</option><option value="linked">{t('SavedViews.linked')}</option>
              </select>
            </>}
            {!draft && <label className="workbench-search"><SearchIcon /><input type="search" aria-label={t('SavedViews.keyword')} placeholder={t('SavedViews.keyword')}
              maxLength={500} value={keyword} onChange={event => setKeyword(event.target.value)} /></label>}
          </div>
        </div>
        <div className="workbench-content" data-editor={Boolean(draft) || undefined}>
          <div className="workbench-results">
            <section className="workbench-panel workbench-rows" aria-label={t(`SavedViews.${config.query.dataset}`)}>
              <header className="workbench-panel-heading">
                <span id={statusId} hidden>{t('Matter.matters')}</span>
                <div className="matter-filters" role="group" aria-labelledby={statusId}>
                  {([
                    ['all', t('SavedViews.any')], ['active', preview?.result ? t('Matter.activeCount', { count: activeRows.length }) : t('SavedViews.active')],
                    ['approvals', preview?.result ? t('Matter.approvalCount', { count: approvalRows.length }) : t('SavedViews.approvals')],
                    ['cancelled', preview?.result ? t('Matter.showCancelled', { count: cancelledRows.length }) : t('Matter.cancelled')]
                  ] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={status === id}
                    onClick={() => { setStatus(id); setStageFilter('') }}>{label}</button>)}
                </div>
                {preview?.result && <span className="workbench-count">{t('SavedViews.count', { count: visible.length })}</span>}
              </header>
              {preview?.result ? <WorkbenchLayout config={config} rows={visible} space={space} stages={stageColumns} selectedId={focused?.id}
                onSelect={select} onDetails={selectMatter} onEditPublication={selectPublication} runs={byMatter} /> : !preview?.error &&
                <p className="workbench-empty" role="status">{t(validConfig.success ? 'SavedViews.previewing' : 'SavedViews.invalidDraft')}</p>}
            </section>
            {gallerySchedule && selectedMatter && <section className="workbench-panel workbench-companion">
              <header className="workbench-panel-heading"><h2>{t('SavedViews.deliveries')}</h2><span>{selectedMatter.title}</span></header>
              <PublicationList publications={selectedMatter.publications} onEdit={entry => setEdit({ type: 'publication', matter: selectedMatter, entry })} />
            </section>}
          </div>
          {draft ? <WorkbenchViewEditor draft={draft} update={setDraft} space={space} nodes={nodes} recipes={registry.recipes} busy={busy} error={saveError} outdated={outdated}
            save={copy => void saveView(copy)} remove={() => void deleteView()} close={() => setDraft(undefined)} refresh={registry.refresh}
            reload={() => { if (latest) startEditing(draftOf(latest)); else setDraft(undefined) }} /> : focused && <aside className="workbench-panel workbench-inspector" aria-label={t('SavedViews.inspect')} data-testid="workbench-inspector">
            <div className="workbench-inspector-content">
              <header>
                {stringField(focused, 'builtin:externalKey') && <span className="workbench-source-badge">{stringField(focused, 'builtin:sourceBinding')} · {stringField(focused, 'builtin:externalKey')}</span>}
                {external && (external.protocol === 'https:' || external.protocol === 'http:') && <a href={external.href} target="_blank" rel="noreferrer">{t('SavedViews.externalUrl')} <ExternalIcon /></a>}
              </header>
              <h2>{rowTitle(focused, config)}</h2>
              {snapshot && config.query.dataset === 'sources' && !config.slots.preview.some(slot => 'builtin' in slot.field && slot.field.builtin === 'snapshot') &&
                <section className="workbench-inspector-slot"><h3>{t('SavedViews.snapshot')}</h3><p>{snapshot}</p></section>}
              <InspectorSlots row={focused} slots={config.slots.preview.filter(slot => slot.render !== 'publications' || !selectedMatter)} space={space} />
              {selectedMatter && !gallerySchedule && selectedMatter.publications.length > 0 && <section className="workbench-inspector-slot">
                <h3>{t('SavedViews.publications')}</h3><PublicationList publications={selectedMatter.publications} onEdit={entry => setEdit({ type: 'publication', matter: selectedMatter, entry })} />
              </section>}
              {selectedMatter && selectedMatter.media.length > 0 && <details className="workbench-inspector-media">
                <summary>{t('SavedViews.editMedia')}</summary>
                <div className="workbench-button-row">{selectedMatter.media.map(entry => <button type="button" className="button" key={entry.id} onClick={() => setEdit({ type: 'media', matter: selectedMatter, entry })}>
                  {entry.name ?? t(`SavedViews.${entry.kind}`)}
                </button>)}</div>
              </details>}
            </div>
            {selectedMatter && <footer className="workbench-inspector-footer">
              <div className="workbench-button-row workbench-inspector-actions">
                <button type="button" className="button" data-testid="workbench-attach-media" onClick={() => setEdit({ type: 'media', matter: selectedMatter })}>{t('SavedViews.attachMedia')}</button>
                <button type="button" className="button" data-testid="workbench-add-publication" onClick={() => setEdit({ type: 'publication', matter: selectedMatter })}>{t('SavedViews.addPublication')}</button>
              </div>
              <div className="workbench-button-row workbench-open-row">
                <button type="button" className="button" onClick={() => selectMatter(selectedMatter.id)}>{t('SavedViews.details')}</button>
                <button type="button" className="button primary" data-testid="open-matter-workspace" onClick={() => onOpenMatter(selectedMatter, currentRecipe)}>{t('SavedViews.open')}</button>
              </div>
            </footer>}
          </aside>}
        </div>
      </> : <p className="workbench-empty">{t(registry.ready ? 'SavedViews.chooseView' : 'SavedViews.loading')}</p>}
      <footer className="board-config-footer"><button type="button" className="link-button" data-testid="board-configure" onClick={() => openWorkspaceDrawer('workflow')}>{t('Workbench.configureSpace')}</button></footer>
    </div>
    {edit && <WorkbenchMatterDialog edit={edit} close={() => { dismissError(); setEdit(undefined) }} />}
  </section>
}
