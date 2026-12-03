import { useState, type ReactNode } from 'react'
import { type RpcResult } from '@conclave/protocol'
import { assemblyCategories, assemblyCategory } from '../assembly-navigation'
import { openWorkspaceDrawer, perform, setSection, setSettingsOpen, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { useSavedWorkbenchViews } from '../saved-workbench-state'
import { formatBytes } from '../wire-entries'
import { DeliverySettings } from './DeliverySettings'
import { IntakeSettings } from './IntakeSettings'
import { ToolkitAssembly } from './ToolkitAssembly'
import { ArrowLeftIcon, DownloadIcon, FolderIcon, LinkIcon, PlugIcon, PulseIcon, SearchIcon } from './icons'
import './assembly-hub.css'

const icons = { in: DownloadIcon, context: FolderIcon, out: LinkIcon, tools: PlugIcon, runtime: PulseIcon }

function ContextCatalog() {
  const { space } = useActiveSpace()
  const resources = useCore(s => s.resources)
  const { views, recipes } = useSavedWorkbenchViews(space.id)
  return <div className="assembly-stack"><section className="assembly-panel">
    <header><h3>{space.name}</h3><button className="button" onClick={() => openWorkspaceDrawer('resources')}>{t('Assembly.resourceEdit')}</button></header>
    {resources.length ? resources.map(r => <div className="assembly-record" key={r.id}><strong>{r.label}</strong><code>{r.uriOrPath}</code><span>{r.nodeId} · {r.defaultAccess}</span></div>) : <p>{t('Assembly.resourceEmpty')}</p>}
  </section><section className="assembly-panel"><header><h3>{t('Assembly.presets')}</h3><button className="button" onClick={() => setSection('matters')}>{t('Shell.matters')}</button></header>
    {views.map(view => <div className="assembly-line" key={view.id}><strong>{view.name}</strong><span>{view.layout.kind}</span></div>)}
    {recipes.filter(recipe => recipe.toolkitBundleIds.length > 0).map(row => <div className="assembly-line" key={row.id}><strong>{row.name}</strong><span>{row.toolkitBundleIds.join(' · ')}</span></div>)}
  </section></div>
}

export function TranscriptRetention() {
  const [days, setDays] = useState(90)
  const [preview, setPreview] = useState<RpcResult<'sessionImports.prunePreview'> | null>(null)
  const [result, setResult] = useState<RpcResult<'sessionImports.prune'> | null>(null)
  const [busy, setBusy] = useState(false)
  return <section className="assembly-panel" data-testid="session-retention">
    <header><h3>{t('Assembly.retention')}</h3></header><p>{t('Assembly.retentionHint')}</p>
    <div className="assembly-actions"><label>{t('Assembly.age')} <select className="input" value={days} disabled={busy} onChange={e => {
      setDays(Number(e.target.value)); setPreview(null); setResult(null)
    }}>{[7, 30, 90, 365].map(n => <option key={n} value={n}>{t('Assembly.days', { days: n })}</option>)}</select></label>
    <button type="button" className="button" disabled={busy} onClick={async () => {
      setBusy(true); setPreview(await perform(c => c.call('sessionImports.prunePreview', { retentionDays: days }))); setResult(null); setBusy(false)
    }}>{t('Assembly.previewPrune')}</button></div>
    {preview && <div className="assembly-actions" role="status">{t('Assembly.pruneSize', { count: preview.count, size: formatBytes(preview.bytes) })}
      {preview.count > 0 && <button type="button" className="button danger" disabled={busy} onClick={async () => {
        setBusy(true); setResult(await perform(c => c.call('sessionImports.prune', { retentionDays: days, fingerprint: preview.fingerprint }))); setPreview(null); setBusy(false)
      }}>{t('Assembly.confirmPrune')}</button>}</div>}
    {result && <p role="status">{t('Assembly.reclaimed', { count: result.removed, size: formatBytes(result.bytes) })}</p>}
  </section>
}

function RuntimeCatalog() {
  const nodes = useCore(s => s.nodes)
  const retention = useCore(s => s.rpc?.features.includes('session-retention'))
  return <div className="assembly-stack"><section className="assembly-panel"><header><h3>{t('Shell.nodes')}</h3>
    <button className="button" onClick={() => setSection('nodes')}>{t('Assembly.openNodes')}</button></header>
    {nodes.map(node => <div className="assembly-line" key={node.id}><strong>{node.label}</strong><span>{node.transport.kind} · {node.status}</span></div>)}
  </section>{retention && <TranscriptRetention />}</div>
}

const bodies = { in: IntakeSettings, context: ContextCatalog, out: DeliverySettings, tools: ToolkitAssembly, runtime: RuntimeCatalog }

type SectionLink = { id: string; title: string }
export function AssemblyHub({ section, sections, searchResults, query, setQuery, children }: {
  section: string; sections: readonly SectionLink[]; searchResults: readonly SectionLink[]; query: string; setQuery: (value: string) => void; children: ReactNode
}) {
  const category = assemblyCategory(section)
  const CategoryBody = bodies[category]
  const isHome = section === category
  const choose = (id: string) => { setSettingsOpen(true, id); setQuery('') }
  return <div className="settings assembly-hub" data-testid="global-settings">
    <aside className="settings-nav" aria-label={t('SettingsPage.settingsCategories')}>
      <div className="settings-nav-top"><button type="button" className="settings-back icon-button" aria-label={t('SettingsPage.back', { value1: '' })} onClick={() => setSettingsOpen(false)}><ArrowLeftIcon /></button>
        <h1>{t('Assembly.title')}</h1></div>
      <div className="settings-search"><SearchIcon /><input className="input" type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder={t('SettingsPage.searchSettings')} aria-label={t('SettingsPage.searchSettings')} /></div>
      <nav className="assembly-categories">{assemblyCategories.map(c => { const Icon = icons[c.id]; return <button key={c.id} type="button" data-testid={'assembly-' + c.id}
        className="settings-nav-item" aria-current={category === c.id ? 'page' : undefined} onClick={() => choose(c.id)}>
        <Icon /><span><strong>{t(`Assembly.${c.id}`)}</strong><small>{t(`Assembly.${c.id}Hint`)}</small></span></button> })}</nav>
    </aside>
    <div className="settings-content" key={section}><div className="settings-inner" data-section={section}>
      <header className="settings-section-header"><h2>{t(`Assembly.${category}`)}</h2></header>
      <nav className="assembly-sections" aria-label={t('Assembly.options')}>
        {!query && <button className="button" aria-pressed={isHome} onClick={() => choose(category)}>{t('Shell.overview')}</button>}
        {(query ? searchResults : sections.filter(s => assemblyCategory(s.id) === category)).map(s =>
          <button key={s.id} className="button" type="button" aria-pressed={s.id === section} data-testid={'settings-' + s.id} onClick={() => choose(s.id)}>{s.title}</button>)}
        {query && searchResults.length === 0 && <span role="status">{t('SettingsPage.noSettingsFoundFor', { value1: query })}</span>}
      </nav>
      {isHome ? <CategoryBody /> : children}
    </div></div>
  </div>
}
