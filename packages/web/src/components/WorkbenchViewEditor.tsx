import { useId, useState } from 'react'
import {
  AgentKind, LaunchRecipe, WORKBENCH_SLOT_FIELD_KINDS, WorkbenchDataset, WorkbenchLayoutKind, WorkbenchSlotRender,
  workbenchFieldKey, workbenchViewLayout,
  type Node, type SavedWorkbenchView, type WorkbenchSpaceV2, type WorkbenchViewConfig, type WorkbenchViewField,
  type WorkbenchViewFilter, type WorkbenchViewSlot
} from '@conclave/protocol'
import { askConfirm } from '../confirm-dialog'
import { openWorkbenchViewCoauthor, useCore } from '../core-store'
import { t, type MessageKey } from '../i18n'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { workbenchError } from '../saved-workbench-state'
import { savedViewName, workbenchFieldKind, workbenchFieldLabel, workbenchFields, workbenchLayoutLabel } from '../workbench-view-text'
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, PlusIcon } from './icons'

export type ViewDraft = { name: string; source?: SavedWorkbenchView; config: WorkbenchViewConfig }

type EditorProps = {
  draft: ViewDraft
  update: (draft: ViewDraft) => void
  space: WorkbenchSpaceV2
  nodes: Node[]
  recipes: LaunchRecipe[]
  close: () => void
  save: (copy: boolean) => void
  remove: () => void
  reload: () => void
  refresh: () => void
  error?: string
  outdated: boolean
  busy: boolean
}

type FieldProps = { space: WorkbenchSpaceV2; fields: WorkbenchViewField[] }

function FieldSelect({ value, onChange, fields, space, optional = false }: FieldProps & {
  value?: WorkbenchViewField; onChange: (value?: WorkbenchViewField) => void; optional?: boolean
}) {
  const key = value && workbenchFieldKey(value)
  const missing = value && !fields.some(field => workbenchFieldKey(field) === key)
  return <select aria-label={t('SavedViews.field')} value={key ?? ''} onChange={event => onChange(fields.find(field => workbenchFieldKey(field) === event.target.value))}>
    {optional && <option value="">{t('SavedViews.none')}</option>}
    {missing && <option value={key}>{workbenchFieldLabel(value, space)}</option>}
    {fields.map(field => <option key={workbenchFieldKey(field)} value={workbenchFieldKey(field)}>{workbenchFieldLabel(field, space)}</option>)}
  </select>
}

const operators = ['eq', 'in', 'contains'] as const
function filterOperators(kind: ReturnType<typeof workbenchFieldKind>): readonly WorkbenchViewFilter['op'][] {
  if (kind === 'date' || kind === 'boolean') return ['eq']
  return operators
}

function filterValue(field: WorkbenchViewField, op: WorkbenchViewFilter['op'], text: string, space: WorkbenchSpaceV2): WorkbenchViewFilter {
  if (op === 'in') return { field, op, value: text.split(',').map(entry => entry.trim()).filter(Boolean) }
  if (op === 'contains') return { field, op, value: text }
  const kind = workbenchFieldKind(field, space)
  const value = kind === 'boolean' ? text === 'true' : kind === 'date' && text ? Number(text) : text
  return { field, op, value }
}

function FilterRow({ filter, change, remove, fields, space }: FieldProps & {
  filter: WorkbenchViewFilter; change: (filter: WorkbenchViewFilter) => void; remove: () => void
}) {
  const [buffer, setBuffer] = useState<{ filter: WorkbenchViewFilter; text: string }>()
  const kind = workbenchFieldKind(filter.field, space)
  const text = buffer?.filter === filter ? buffer.text : Array.isArray(filter.value) ? filter.value.join(', ') : String(filter.value)
  const update = (value: string) => {
    const next = filterValue(filter.field, filter.op, value, space)
    setBuffer({ filter: next, text: value })
    change(next)
  }
  const inputLabel = t('SavedViews.filterValue')
  return <div className="workbench-editor-condition">
    <FieldSelect value={filter.field} fields={fields} space={space} onChange={field => field && change(filterValue(field, 'eq', '', space))} />
    <select aria-label={t('SavedViews.operator')} value={filter.op} onChange={event => {
      const op = operators.find(item => item === event.target.value)
      if (op) change(filterValue(filter.field, op, text, space))
    }}>{filterOperators(kind).map(op => <option key={op} value={op}>{t(`SavedViews.${op}`)}</option>)}</select>
    <button type="button" className="icon-button" aria-label={t('SavedViews.remove')} onClick={remove}><CloseIcon /></button>
    {kind === 'boolean' ? <select className="workbench-condition-value" aria-label={inputLabel} value={text} onChange={event => update(event.target.value)}>
      <option value="true">{t('SavedViews.yes')}</option><option value="false">{t('SavedViews.no')}</option>
    </select> : <input className="workbench-condition-value" aria-label={inputLabel} value={text} type={kind === 'date' ? 'number' : 'text'}
      placeholder={filter.op === 'in' ? t('SavedViews.filterValues') : undefined} onChange={event => update(event.target.value)} />}
  </div>
}

function QueryEditor({ config, change, space, fields }: FieldProps & { config: WorkbenchViewConfig; change: (config: WorkbenchViewConfig) => void }) {
  const { query } = config
  const setQuery = (next: Partial<WorkbenchViewConfig['query']>) => change({ ...config, query: { ...query, ...next } })
  const filterFields = fields.filter(field => !['media', 'publications'].includes(workbenchFieldKind(field, space)))
  const sortFields = filterFields
  return <section className="workbench-editor-section">
    <h3>1. {t('SavedViews.query')}</h3>
    <div className="workbench-form-pair">
      <label>{t('SavedViews.dataset')}<select data-testid="saved-view-dataset" value={query.dataset} onChange={event => setQuery({ dataset: WorkbenchDataset.parse(event.target.value) })}>
        {WorkbenchDataset.options.map(value => <option key={value} value={value}>{t(`SavedViews.${value}`)}</option>)}
      </select></label>
      <label>{t('SavedViews.keyword')}<input value={query.keyword ?? ''} maxLength={500} onChange={event => setQuery({ keyword: event.target.value || undefined })} /></label>
    </div>
    {query.filters.map((filter, index) => <FilterRow key={index} filter={filter} fields={filterFields} space={space}
      change={next => setQuery({ filters: query.filters.map((entry, position) => position === index ? next : entry) })}
      remove={() => setQuery({ filters: query.filters.filter((_entry, position) => position !== index) })} />)}
    {query.sort.map((sort, index) => <div className="workbench-editor-condition" key={index}>
      <FieldSelect value={sort.field} fields={sortFields} space={space} onChange={field => field && setQuery({ sort: query.sort.map((entry, position) => position === index ? { ...entry, field } : entry) })} />
      <select aria-label={t('SavedViews.sortDirection')} value={sort.direction} onChange={event => {
        const direction = event.target.value === 'asc' ? 'asc' : 'desc'
        setQuery({ sort: query.sort.map((entry, position) => position === index ? { ...entry, direction } : entry) })
      }}><option value="asc">{t('SavedViews.asc')}</option><option value="desc">{t('SavedViews.desc')}</option></select>
      <button type="button" className="icon-button" aria-label={t('SavedViews.remove')} onClick={() => setQuery({ sort: query.sort.filter((_entry, position) => position !== index) })}><CloseIcon /></button>
    </div>)}
    <div className="workbench-button-row">
      <button type="button" className="button" disabled={query.filters.length >= 25} onClick={() => setQuery({ filters: [...query.filters, { field: { builtin: 'title' }, op: 'contains', value: '' }] })}><PlusIcon />{t('SavedViews.addFilter')}</button>
      <button type="button" className="button" disabled={query.sort.length >= 8} onClick={() => setQuery({ sort: [...query.sort, { field: { builtin: 'updatedAt' }, direction: 'desc' }] })}><PlusIcon />{t('SavedViews.addSort')}</button>
    </div>
  </section>
}

function LayoutEditor({ config, change, space, fields }: FieldProps & { config: WorkbenchViewConfig; change: (config: WorkbenchViewConfig) => void }) {
  const { layout } = config
  const patch = (next: Partial<WorkbenchViewConfig['layout']>) => change({ ...config, layout: { ...layout, ...next } })
  return <section className="workbench-editor-section">
    <h3>2. {t('SavedViews.layout')}</h3>
    <div className="workbench-form-pair">
      <label>{t('SavedViews.layout')}<select data-testid="saved-view-layout" value={layout.kind} onChange={event => change({ ...config, layout: workbenchViewLayout(WorkbenchLayoutKind.parse(event.target.value), layout.density) })}>
        {WorkbenchLayoutKind.options.map(value => <option key={value} value={value}>{workbenchLayoutLabel(value)}</option>)}
      </select></label>
      <label>{t('SavedViews.density')}<select value={layout.density} onChange={event => patch({ density: event.target.value === 'compact' ? 'compact' : 'comfortable' })}>
        <option value="compact">{t('SavedViews.compact')}</option><option value="comfortable">{t('SavedViews.comfortable')}</option>
      </select></label>
    </div>
    {layout.kind === 'gallery' && <label>{t('SavedViews.ratio')}
      <select data-testid="saved-view-cover-ratio" value={layout.coverRatio ?? '16:9'} onChange={event => {
        const ratio = event.target.value
        if (ratio === '16:9' || ratio === '4:3' || ratio === '1:1') patch({ coverRatio: ratio })
      }}><option>16:9</option><option>4:3</option><option>1:1</option></select>
    </label>}
    {(layout.kind === 'board' || layout.kind === 'groupedList' || layout.kind === 'calendar') && <label>{t('SavedViews.groupBy')}
      <FieldSelect value={layout.groupBy} onChange={groupBy => patch({ groupBy })} fields={fields.filter(field => ['text', 'stage', 'tags', 'boolean', 'date'].includes(workbenchFieldKind(field, space)))} space={space} optional />
    </label>}
    {layout.kind === 'calendar' && <label>{t('SavedViews.dateField')}
      <FieldSelect value={layout.dateField ?? { builtin: 'scheduledAt' }} onChange={dateField => patch({ dateField })} fields={fields.filter(field => workbenchFieldKind(field, space) === 'date')} space={space} />
    </label>}
  </section>
}

const titleRenders = ['text', 'stage', 'date', 'tags'] as const
const coverRenders = ['thumbnail'] as const
const defaultTitle: WorkbenchViewSlot = { field: { builtin: 'title' }, render: 'text' }
const defaultCover: WorkbenchViewSlot = { field: { related: 'cover' }, render: 'thumbnail' }

function SlotRow({ slot, change, fields, space, renders, label, remove, up, down }: FieldProps & {
  slot: WorkbenchViewSlot; change: (slot: WorkbenchViewSlot) => void; renders: readonly WorkbenchSlotRender[];
  label?: string; remove?: () => void; up?: () => void; down?: () => void
}) {
  const forRender = (render: WorkbenchSlotRender) => fields.filter(field => WORKBENCH_SLOT_FIELD_KINDS[render].includes(workbenchFieldKind(field, space)))
  return <div className="workbench-slot-editor">
    {label && <strong>{label}</strong>}
    <FieldSelect value={slot.field} fields={forRender(slot.render)} space={space} onChange={field => field && change({ ...slot, field })} />
    <select aria-label={t('SavedViews.render')} value={slot.render} onChange={event => {
      const render = WorkbenchSlotRender.parse(event.target.value)
      const choices = forRender(render)
      const field = choices.find(item => workbenchFieldKey(item) === workbenchFieldKey(slot.field)) ?? choices[0]
      if (field) change({ render, field })
    }}>{renders.map(render => <option key={render} value={render} disabled={!forRender(render).length}>{t(`SavedViews.${render}`)}</option>)}</select>
    {remove && <div className="workbench-slot-actions">
      <button type="button" className="icon-button" aria-label={t('SavedViews.up')} onClick={up} disabled={!up}><ArrowUpIcon /></button>
      <button type="button" className="icon-button" aria-label={t('SavedViews.down')} onClick={down} disabled={!down}><ArrowDownIcon /></button>
      <button type="button" className="icon-button" aria-label={t('SavedViews.remove')} onClick={remove}><CloseIcon /></button>
    </div>}
  </div>
}

function SlotList({ name, entries, onChange, ...fields }: FieldProps & {
  name: 'meta' | 'preview'; entries: WorkbenchViewSlot[]; onChange: (entries: WorkbenchViewSlot[]) => void
}) {
  const move = (index: number, step: number) => {
    const next = [...entries]
    const [held] = next.splice(index, 1)
    if (!held) return
    next.splice(index + step, 0, held)
    onChange(next)
  }
  return <fieldset className="workbench-slot-list" data-testid={`saved-view-${name}-slots`}>
    <legend>{t(`SavedViews.${name}`)}</legend>
    {entries.map((slot, index) => <SlotRow key={index} {...fields} slot={slot} renders={WorkbenchSlotRender.options}
      change={next => onChange(entries.map((entry, position) => position === index ? next : entry))}
      remove={() => onChange(entries.filter((_entry, position) => position !== index))}
      up={index > 0 ? () => move(index, -1) : undefined} down={index < entries.length - 1 ? () => move(index, 1) : undefined} />)}
    <button type="button" className="button" disabled={entries.length >= 16} onClick={() => onChange([...entries, defaultTitle])}><PlusIcon />{t('SavedViews.addSlot')}</button>
  </fieldset>
}

function SlotsEditor({ config, change, ...fields }: FieldProps & { config: WorkbenchViewConfig; change: (config: WorkbenchViewConfig) => void }) {
  const { slots } = config
  const patch = (next: Partial<typeof slots>) => change({ ...config, slots: { ...slots, ...next } })
  return <section className="workbench-editor-section">
    <h3>3. {t('SavedViews.slots')}</h3>
    <SlotRow label={t('SavedViews.title')} slot={slots.title} {...fields} renders={titleRenders} change={title => patch({ title })} />
    {slots.cover ? <>
      <SlotRow label={t('SavedViews.cover')} slot={slots.cover} {...fields} renders={coverRenders} change={cover => patch({ cover })} />
      <button type="button" className="link-button workbench-editor-inline" onClick={() => patch({ cover: undefined })}>{t('SavedViews.removeCover')}</button>
    </> : <button type="button" className="button" onClick={() => patch({ cover: defaultCover })}><PlusIcon />{t('SavedViews.addCover')}</button>}
    <SlotList name="meta" entries={slots.meta} onChange={meta => patch({ meta })} {...fields} />
    <SlotList name="preview" entries={slots.preview} onChange={preview => patch({ preview })} {...fields} />
  </section>
}

const blankRecipe = { name: '', preferredLayout: 'room', toolkitBundleIds: [] } satisfies Pick<LaunchRecipe, 'name' | 'preferredLayout' | 'toolkitBundleIds'>
type RecipeDraft = Omit<LaunchRecipe, 'id' | 'revision' | 'spaceId'> & Partial<Pick<LaunchRecipe, 'id' | 'revision'>>

function RecipeEditor({ config, change, space, nodes, recipes, refresh }: Pick<EditorProps, 'space' | 'nodes' | 'recipes' | 'refresh'> & {
  config: WorkbenchViewConfig; change: (config: WorkbenchViewConfig) => void
}) {
  const rpc = useCore(state => state.rpc)
  const [draft, setDraft] = useState<RecipeDraft>()
  const [toolkits, setToolkits] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const selected = recipes.find(recipe => recipe.id === config.launchRecipeId)
  const patch = (next: Partial<RecipeDraft>) => { if (draft) setDraft({ ...draft, ...next }) }
  const begin = (next: RecipeDraft) => { setDraft(next); setError(undefined); setToolkits(next.toolkitBundleIds.join(', ')) }
  const save = async () => {
    if (!rpc || !draft || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const saved = await rpc.call('launchRecipes.save', {
        ...draft, spaceId: space.id, expectedRevision: draft.revision ?? 0,
        toolkitBundleIds: toolkits.split(',').map(name => name.trim()).filter(Boolean)
      })
      change({ ...config, launchRecipeId: saved.id })
      refresh()
      setDraft(undefined)
    } catch (error) { setError(workbenchError(error)) }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (!rpc || !selected || busy || !await askConfirm({ message: t('SavedViews.confirmRecipe', { name: selected.name }), danger: true })) return
    setBusy(true)
    setError(undefined)
    try {
      await rpc.call('launchRecipes.delete', { spaceId: space.id, id: selected.id, expectedRevision: selected.revision })
      change({ ...config, launchRecipeId: null })
      refresh()
      setDraft(undefined)
    } catch (error) { setError(workbenchError(error)) }
    finally { setBusy(false) }
  }
  return <section className="workbench-editor-section">
    <h3>4. {t('SavedViews.recipe')}</h3>
    <select aria-label={t('SavedViews.recipe')} value={config.launchRecipeId ?? ''} onChange={event => {
      change({ ...config, launchRecipeId: event.target.value || null }); setDraft(undefined); setError(undefined)
    }}><option value="">{t('SavedViews.none')}</option>{recipes.map(recipe => <option value={recipe.id} key={recipe.id}>{recipe.name}</option>)}</select>
    {draft ? <>
      <label>{t('SavedViews.recipeName')}<input data-testid="saved-view-recipe-name" maxLength={100} value={draft.name} onChange={event => patch({ name: event.target.value })} /></label>
      <div className="workbench-form-pair">
        <label>{t('SavedViews.preferredLayout')}<select data-testid="saved-view-recipe-layout" value={draft.preferredLayout} onChange={event => patch({ preferredLayout: event.target.value === 'tiled' ? 'tiled' : 'room' })}>
          <option value="room">{t('SavedViews.room')}</option><option value="tiled">{t('SavedViews.tiled')}</option>
        </select></label>
        <label>{t('SavedViews.node')}<select data-testid="saved-view-recipe-node" value={draft.recommendedNodeId ?? ''} onChange={event => patch({ recommendedNodeId: event.target.value || null })}>
          <option value="">{t('SavedViews.none')}</option>{nodes.map(node => <option value={node.id} key={node.id}>{node.label}</option>)}
        </select></label>
      </div>
      <label>{t('SavedViews.defaultAgent')}<select data-testid="saved-view-recipe-agent" value={draft.defaultAgent ?? ''} onChange={event => patch({ defaultAgent: AgentKind.safeParse(event.target.value).data ?? null })}>
        <option value="">{t('SavedViews.none')}</option>{AgentKind.options.map(agent => <option value={agent} key={agent}>{agentLabel(agent)}</option>)}
      </select></label>
      <label>{t('SavedViews.toolkits')}<input value={toolkits} onChange={event => setToolkits(event.target.value)} /></label>
      <label>{t('SavedViews.note')}<textarea rows={2} value={draft.note ?? ''} maxLength={1000} onChange={event => patch({ note: event.target.value })} /></label>
      <div className="workbench-button-row">
        <button type="button" className="button" data-testid="saved-view-recipe-save" disabled={busy || !draft.name.trim()} onClick={() => void save()}>{t('SavedViews.saveRecipe')}</button>
        <button type="button" className="link-button" onClick={() => setDraft(undefined)}>{t('ConfirmDialog.cancel')}</button>
      </div>
    </> : <div className="workbench-button-row">
      <button type="button" className="button" data-testid="saved-view-recipe-new" onClick={() => begin(blankRecipe)}>{t('SavedViews.newRecipe')}</button>
      {selected && <>
        <button type="button" className="button" onClick={() => begin(selected)}>{t('SavedViews.editRecipe')}</button>
        <button type="button" className="link-button" onClick={() => void remove()} disabled={busy}>{t('SavedViews.deleteRecipe')}</button>
      </>}
    </div>}
    {error && <p className="workbench-error" role="alert">{error}</p>}
    {draft?.id && selected?.id === draft.id && selected.revision !== draft.revision && <button type="button" className="link-button" onClick={() => begin(selected)}>{t('SavedViews.latest')}</button>}
  </section>
}

function CoauthorEditor({ view }: { view: SavedWorkbenchView }) {
  const [instruction, setInstruction] = useState('')
  const [agent, setAgent] = useState<AgentKind>()
  const agents = useInstalledAgents()
  return <section className="workbench-editor-section workbench-coauthor">
    <h3>{t('SavedViews.coauthor')}</h3>
    <textarea data-testid="saved-view-coauthor-instruction" aria-label={t('SavedViews.coauthor')} rows={2} maxLength={2000} placeholder={t('SavedViews.agentHint')} value={instruction} onChange={event => setInstruction(event.target.value)} />
    <div className="workbench-button-row">
      <select data-testid="saved-view-coauthor-agent" aria-label={t('SavedViews.agent')} value={agent ?? ''} onChange={event => setAgent(AgentKind.safeParse(event.target.value).data)}>
        <option value="">{t('SavedViews.defaultAgent')}</option>{agents.map(value => <option value={value} key={value}>{agentLabel(value)}</option>)}
      </select>
      <button type="button" className="button" data-testid="saved-view-coauthor" disabled={!instruction.trim()}
        onClick={() => openWorkbenchViewCoauthor(view, agent, instruction.trim())}>{t('SavedViews.agentOpen')}</button>
    </div>
  </section>
}

export function WorkbenchViewEditor({ draft, update, space, nodes, recipes, close, save, remove, reload, refresh, error, outdated, busy }: EditorProps) {
  const heading = useId()
  const fields = workbenchFields(space, draft.config.query.dataset, draft.config.layout.kind)
  const change = (config: WorkbenchViewConfig) => update({ ...draft, config })
  const title: MessageKey = draft.source ? 'SavedViews.edit' : 'SavedViews.new'
  return <aside className="workbench-panel workbench-editor" data-testid="saved-view-editor" aria-labelledby={heading}>
    <header className="workbench-panel-heading"><h2 id={heading}>{t(title)}{draft.source && ` · ${savedViewName(draft.source)}`}</h2>
      <button type="button" className="icon-button" onClick={close} aria-label={t('BackdropPicker.close')}><CloseIcon /></button></header>
    <div className="workbench-editor-body">
      <label>{t('SavedViews.name')}<input data-testid="saved-view-name" autoFocus value={draft.name} maxLength={100} onChange={event => update({ ...draft, name: event.target.value })} /></label>
      <QueryEditor config={draft.config} change={change} fields={fields} space={space} />
      <LayoutEditor config={draft.config} change={change} fields={fields} space={space} />
      <SlotsEditor config={draft.config} change={change} fields={fields} space={space} />
      <RecipeEditor config={draft.config} change={change} space={space} nodes={nodes} recipes={recipes} refresh={refresh} />
      {draft.source && !outdated && <CoauthorEditor view={draft.source} />}
    </div>
    <footer className="workbench-editor-footer">
      {(error || outdated) && <div className="workbench-conflict" role="alert">
        <span>{error ?? t('SavedViews.conflict')}</span>{outdated && <button type="button" className="link-button" onClick={reload}>{t('SavedViews.latest')}</button>}
      </div>}
      <div className="workbench-button-row">
        {draft.source && <>
          <button type="button" className="link-button" disabled={busy || outdated} onClick={remove}>{t('SavedViews.delete')}</button>
          <button type="button" className="button" data-testid="saved-view-save-as" disabled={busy || !draft.name.trim()} onClick={() => save(true)}>{t('SavedViews.saveAs')}</button>
        </>}
        <button type="button" className="button primary" data-testid="saved-view-save" disabled={busy || outdated || !draft.name.trim()} onClick={() => save(false)}>{t('SavedViews.save')}</button>
      </div>
    </footer>
  </aside>
}
