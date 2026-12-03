import { Fragment, useState } from 'react'
import {
  workbenchFieldKey, type MatterMedia, type Publication, type WorkbenchFieldValue, type WorkbenchSpaceV2,
  type WorkbenchViewConfig, type WorkbenchViewField, type WorkbenchViewRow, type WorkbenchViewSlot, type WorkRun
} from '@conclave/protocol'
import { useImageUrl } from '../attachment-images'
import { t } from '../i18n'
import { normalizeMatterStage, pendingGate, runStatusText } from '../matter-board'
import { workbenchDate, workbenchFieldKind, workbenchFieldLabel } from '../workbench-view-text'
import { ExternalIcon, ImageIcon, PlayIcon } from './icons'
import { RunGateAction } from './RunGateAction'

type SpaceFields = Pick<WorkbenchSpaceV2, 'stages' | 'fields'>
type Stage = { key: string; title: string }

type LayoutProps = {
  config: WorkbenchViewConfig
  rows: WorkbenchViewRow[]
  space: SpaceFields
  stages: Stage[]
  selectedId?: string
  onSelect: (row: WorkbenchViewRow) => void
  onDetails: (matterId: string) => void
  onEditPublication?: (row: WorkbenchViewRow) => void
  runs: Map<string, WorkRun[]>
}

export function fieldValue(row: WorkbenchViewRow, field: WorkbenchViewField): WorkbenchFieldValue | undefined {
  return row.values[workbenchFieldKey(field)]
}

export function fieldText(value: WorkbenchFieldValue | undefined): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return t(value ? 'SavedViews.yes' : 'SavedViews.no')
  if (Array.isArray(value)) return value.filter(entry => typeof entry === 'string').join(' · ')
  return ''
}

export function rowTitle(row: WorkbenchViewRow, config: WorkbenchViewConfig): string {
  const value = fieldValue(row, config.slots.title.field)
  return config.slots.title.render === 'date' && typeof value === 'number'
    ? workbenchDate(value)
    : fieldText(value) || fieldText(row.values['builtin:title']) || t('SavedViews.none')
}

export function publicationList(value: WorkbenchFieldValue | undefined): Publication[] {
  return Array.isArray(value) ? value.filter(entry => typeof entry === 'object') : []
}

function mediaValue(value: WorkbenchFieldValue | undefined): MatterMedia | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function webUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = URL.parse(value)
  if (url?.protocol === 'https:' || url?.protocol === 'http:') return url.href
}

export function MediaPreview({ media, cover }: { media?: MatterMedia; cover: boolean }) {
  const attachment = useImageUrl(media?.attachmentId ?? '')
  const url = webUrl(media?.url)
  const poster = webUrl(media?.posterUrl)
  const src = media?.kind === 'image' ? attachment ?? url : poster
  const [unavailable, setUnavailable] = useState<string>()
  const full = url && unavailable !== url && !cover
  if (full && media?.kind === 'video') return <video controls preload="none" src={url} poster={poster}
    aria-label={media.name ?? t('SavedViews.video')} onError={() => setUnavailable(url)} />
  if (full && media?.kind === 'audio') return <audio controls preload="none" src={url}
    aria-label={media.name ?? t('SavedViews.audio')} onError={() => setUnavailable(url)} />
  if (src && unavailable !== src) return <img src={src} loading="lazy" alt={media?.name ?? (cover ? t('SavedViews.cover') : t('SavedViews.mediaImage'))}
    referrerPolicy="no-referrer" onError={() => setUnavailable(src)} />
  return <div className="workbench-media-fallback">
    {media?.kind === 'video' || media?.kind === 'audio' ? <PlayIcon /> : <ImageIcon />}
    <span>{t(cover ? 'SavedViews.noCover' : 'SavedViews.noMedia')}</span>
  </div>
}

const stageTitle = (space: SpaceFields, value: string) => {
  if (value === 'abandoned') return t('Matter.cancelled')
  const stage = normalizeMatterStage(space, value)
  return space.stages.find(entry => entry.key === stage)?.title ?? value
}

export function WorkbenchSlot({ row, slot, space }: { row: WorkbenchViewRow; slot: WorkbenchViewSlot; space: SpaceFields }) {
  const value = fieldValue(row, slot.field)
  const text = fieldText(value)
  switch (slot.render) {
    case 'thumbnail':
    case 'videoPreview': {
      const media = mediaValue(value)
      return <MediaPreview key={media?.id} media={media} cover={slot.render === 'thumbnail'} />
    }
    case 'tags': {
      const tags = typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) :
        Array.isArray(value) ? value.filter(entry => typeof entry === 'string') : []
      return <span className="workbench-tags">{[...new Set(tags)].map(tag => <span key={tag} className="workbench-tag">{tag}</span>)}</span>
    }
    case 'date':
      return typeof value === 'number' && !Number.isNaN(new Date(value).getTime()) ? <time dateTime={new Date(value).toISOString()}>{workbenchDate(value)}</time> : null
    case 'stage': {
      if (!text) return null
      const label = 'builtin' in slot.field && slot.field.builtin === 'publicationStatus' ? publicationStatus(text) : stageTitle(space, text)
      return <span className="workbench-tag" data-stage={text}>{label}</span>
    }
    case 'outline':
    case 'diffSummary':
      return text ? <pre className="workbench-excerpt">{text}</pre> : null
    case 'links': {
      const urls = Array.isArray(value) ? value.filter(entry => typeof entry === 'string') : [text]
      return <>{urls.map(webUrl).filter((url): url is string => Boolean(url)).map(url => <a key={url}
        href={url} target="_blank" rel="noreferrer">{url}<ExternalIcon /></a>)}</>
    }
    case 'publications':
      return <PublicationList publications={publicationList(value)} />
    default:
      return text ? <span>{text}</span> : null
  }
}

export function publicationStatus(status: string): string {
  switch (status) {
    case 'draft': case 'review': case 'scheduled': case 'published': return t(`SavedViews.${status}`)
    default: return status
  }
}

export function PublicationList({ publications, onEdit }: { publications: Publication[]; onEdit?: (entry: Publication) => void }) {
  if (!publications.length) return null
  return <div className="workbench-publications" data-testid="workbench-publications">{publications.map(entry => <div key={entry.id} data-publication-id={entry.id}>
    <strong>{entry.channel}{entry.account && ` · ${entry.account}`}</strong>
    <span>{[entry.titleOverride, entry.assetVersion].filter(Boolean).join(' · ') || '—'}</span>
    <span>{entry.scheduledAt === undefined ? t('SavedViews.unscheduled') : workbenchDate(entry.scheduledAt)}</span>
    <span className="workbench-tag" data-stage={entry.status}>{publicationStatus(entry.status)}</span>
    {entry.externalUrl && <a href={webUrl(entry.externalUrl)} target="_blank" rel="noreferrer" aria-label={t('SavedViews.externalUrl')}><ExternalIcon /></a>}
    {onEdit && <button type="button" className="link-button" onClick={() => onEdit(entry)}>{t('SavedViews.editPublication')}</button>}
  </div>)}</div>
}

function RowTitle({ row, config, onDetails, onSelect }: Pick<LayoutProps, 'config' | 'onDetails' | 'onSelect'> & { row: WorkbenchViewRow }) {
  return <button type="button" className="matter-row matter-card-title workbench-row-title" onClick={() => row.matterId ? onDetails(row.matterId) : onSelect(row)}>
    {rowTitle(row, config)}
  </button>
}

function PreviewButton({ row, selectedId, onSelect }: Pick<LayoutProps, 'selectedId' | 'onSelect'> & { row: WorkbenchViewRow }) {
  return <button type="button" className="link-button workbench-preview-button" data-testid={`workbench-select-${row.id}`}
    aria-pressed={row.id === selectedId} onClick={() => onSelect(row)}>{t('SavedViews.inspect')}</button>
}

function RunChips({ runs }: { runs: WorkRun[] }) {
  return <>{runs.map(run => pendingGate(run) ? <RunGateAction key={run.id} run={run} /> :
    <small key={run.id} className="run-status" data-status={run.status}>{runStatusText(run.status)}</small>)}</>
}

function WorkbenchCard({ row, gallery, ...props }: LayoutProps & { row: WorkbenchViewRow; gallery?: boolean }) {
  const { config, space, selectedId, onSelect, runs } = props
  const { slots, layout } = config
  const activeRuns = runs.get(row.matterId ?? '') ?? []
  return <article className="matter-card workbench-card" data-row-id={row.id} data-selected={row.id === selectedId || undefined} data-running={activeRuns.length > 0 || undefined}>
    {gallery && <button type="button" className="workbench-cover" data-ratio={layout.coverRatio ?? '16:9'}
      aria-label={`${t('SavedViews.inspect')} ${rowTitle(row, config)}`} onClick={() => onSelect(row)}>
      {slots.cover ? <WorkbenchSlot row={row} slot={slots.cover} space={space} /> : <MediaPreview cover />}
    </button>}
    <div className="workbench-card-info">
      <div className="workbench-row-heading"><RowTitle row={row} {...props} /><PreviewButton row={row} {...props} /></div>
      <div className="workbench-row-meta">{slots.meta.map((slot, index) => <WorkbenchSlot key={index} row={row} slot={slot} space={space} />)}</div>
      <RunChips runs={activeRuns} />
    </div>
  </article>
}

function GalleryGrid(props: LayoutProps) {
  return <div className="workbench-gallery">{props.rows.map(row => <WorkbenchCard key={row.id} row={row} gallery {...props} />)}</div>
}

function MatterTable(props: LayoutProps) {
  const { rows, space, config, selectedId, runs } = props
  return <div className="matter-list-view workbench-table-wrap">
    <table className="workbench-table">
      <thead><tr><th scope="col">{workbenchFieldLabel(config.slots.title.field, space)}</th>
        {config.slots.meta.map((slot, index) => <th scope="col" key={index}>{workbenchFieldLabel(slot.field, space)}</th>)}
        <th scope="col"><span className="workbench-visually-hidden">{t('SavedViews.inspect')}</span></th>
      </tr></thead>
      <tbody>{rows.map(row => <tr className="matter-card" key={row.id} data-row-id={row.id} data-selected={row.id === selectedId || undefined}>
        <td><RowTitle row={row} {...props} /><RunChips runs={runs.get(row.matterId ?? '') ?? []} /></td>
        {config.slots.meta.map((slot, index) => <td key={index}><WorkbenchSlot row={row} slot={slot} space={space} /></td>)}
        <td><PreviewButton row={row} {...props} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

function groupedRows(props: LayoutProps): Map<string, { title: string; rows: WorkbenchViewRow[] }> {
  const { config, rows, space, stages } = props
  const field = config.layout.groupBy ?? { builtin: config.layout.kind === 'board' ? 'stage' : 'sourceBinding' }
  const groupedByStage = 'builtin' in field && field.builtin === 'stage'
  const groupedByDate = workbenchFieldKind(field, space) === 'date'
  const groups = new Map<string, { title: string; rows: WorkbenchViewRow[] }>()
  if (groupedByStage && config.layout.kind === 'board') {
    for (const stage of stages) groups.set(stage.key, { title: stage.title, rows: [] })
  }
  for (const row of rows) {
    const value = fieldValue(row, field)
    const text = groupedByDate && typeof value === 'number' ? workbenchDate(value, false) : fieldText(value)
    const key = groupedByStage ? normalizeMatterStage(space, text) : text
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { title: (groupedByStage ? stageTitle(space, key) : key) || t('SavedViews.ungrouped'), rows: [row] })
  }
  return groups
}

function GroupedLayout(props: LayoutProps) {
  const board = props.config.layout.kind === 'board'
  return <div className={board ? 'matter-columns workbench-columns' : 'workbench-grouped'}>
    {[...groupedRows(props)].map(([key, group]) => <section key={key} data-stage={key}>
      <header><h2>{group.title}</h2><small>{group.rows.length}</small></header>
      <div className="matter-column-cards">{group.rows.map(row => <WorkbenchCard key={row.id} row={row} {...props} />)}
        {group.rows.length === 0 && <div className="matter-column-empty">{t('Matter.emptyStage')}</div>}
      </div>
    </section>)}
  </div>
}

function ScheduleTimeline(props: LayoutProps) {
  const { rows, config, space, selectedId, onEditPublication } = props
  const byChannel = new Map<string, WorkbenchViewRow[]>()
  const dateField: WorkbenchViewField = config.layout.dateField ?? { builtin: 'scheduledAt' }
  const channelField: WorkbenchViewField = config.layout.groupBy ?? { builtin: 'publicationChannel' }
  const metadata = config.slots.meta.filter(slot => workbenchFieldKey(slot.field) !== workbenchFieldKey(dateField))
  for (const row of rows) {
    const channel = typeof fieldValue(row, dateField) === 'number'
      ? fieldText(fieldValue(row, channelField)) || t('SavedViews.ungrouped')
      : t('SavedViews.unscheduled')
    const group = byChannel.get(channel)
    if (group) group.push(row)
    else byChannel.set(channel, [row])
  }
  return <div className="workbench-timeline">{[...byChannel].map(([channel, events]) => <section key={channel}>
    <header><h2>{channel}</h2><small>{events.length}</small></header>
    {events.map(row => <article className="workbench-event" key={row.id} data-row-id={row.id} data-selected={row.id === selectedId || undefined}>
      <WorkbenchSlot row={row} slot={{ field: dateField, render: 'date' }} space={space} />
      <div><RowTitle row={row} {...props} /><div className="workbench-row-meta">
        {metadata.map((slot, index) => <WorkbenchSlot key={index} row={row} slot={slot} space={space} />)}
      </div></div>
      <div className="workbench-event-actions"><PreviewButton row={row} {...props} />
        {row.publicationId && onEditPublication && <button type="button" className="link-button"
          onClick={() => onEditPublication(row)}>{t('SavedViews.editPublication')}</button>}</div>
    </article>)}
  </section>)}</div>
}

export function WorkbenchLayout(props: LayoutProps) {
  const { layout } = props.config
  const renderers = { table: MatterTable, board: GroupedLayout, gallery: GalleryGrid, calendar: ScheduleTimeline, groupedList: GroupedLayout }
  const Renderer = renderers[layout.kind]
  return <div className="workbench-renderer" data-testid="workbench-renderer" data-layout={layout.kind} data-density={layout.density}>
    {props.rows.length === 0 && layout.kind !== 'board' ? <p className="workbench-empty">{t('SavedViews.noRows')}</p> : <Renderer {...props} />}
  </div>
}

export function InspectorSlots({ row, slots, space }: { row: WorkbenchViewRow; slots: WorkbenchViewSlot[]; space: SpaceFields }) {
  return <>{slots.map((slot, index) => {
    const value = fieldValue(row, slot.field)
    if ((value === undefined || value === null || value === '') && !['thumbnail', 'videoPreview'].includes(slot.render)) return null
    return <Fragment key={index}><section className="workbench-inspector-slot" data-slot={workbenchFieldKey(slot.field)}>
      <h3>{workbenchFieldLabel(slot.field, space)}</h3>
      <WorkbenchSlot row={row} slot={slot} space={space} />
    </section></Fragment>
  })}</>
}
