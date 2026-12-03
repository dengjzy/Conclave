import { useEffect, useState } from 'react'
import type { AppHealth, ExternalAppSpec, ToolkitContext, ToolkitState, WatchedMedia } from '@conclave/protocol'
import { perform, setSettingsOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { useWorkspaceToolkits } from '../workspace-toolkits'
import { CopyButton } from './CopyButton'
import './workspace-toolkits.css'

export function ScopedToolCatalog({ tools }: { tools: ToolkitState['tools'] }) {
  const [filter, setFilter] = useState('')
  const [scope, setScope] = useState('')
  const rows = tools.filter(tool => (!scope || tool.scopes.some(s => s === scope)) && (tool.name + (tool.repo ?? '')).toLowerCase().includes(filter.toLowerCase()))
  return <div className="toolkit-catalog">
    <div className="toolkit-line"><input aria-label={t('Toolkit.filter')} placeholder={t('Toolkit.filter')} value={filter} onChange={e => setFilter(e.target.value)} />
      <select aria-label={t('Toolkit.scope')} value={scope} onChange={e => setScope(e.target.value)}>
        <option value="">{t('Toolkit.all')}</option>{['core','space','tab','agent'].map(s => <option key={s}>{s}</option>)}
      </select></div>
    <ul>{rows.map(tool => <li key={[tool.kind,tool.repo,tool.name].join('/')}>
      <span title={tool.repo}><b>{tool.name}</b> <small>{tool.kind}</small></span><small>{tool.active ? t('Toolkit.active') : t('Toolkit.inactive')}</small>
    </li>)}</ul>
    {!rows.length && <p className="muted">{t('Toolkit.noTools')}</p>}
  </div>
}

export function AppServiceCard({ app }: { app: ExternalAppSpec }) {
  const rpc = useCore(s => s.rpc)
  const [read, setRead] = useState<AppHealth>()
  const [refresh, setRefresh] = useState(0)
  const [checking, setChecking] = useState(false)
  const { spaceId, id, healthUrl, nodeId } = app
  useEffect(() => {
    if (!rpc || !healthUrl) return
    let active = true
    let current = 0
    const check = () => {
      const seq = ++current
      setChecking(true)
      void rpc.call('externalApps.probe', { spaceId, id }).then(
        result => { if (active && seq === current) setRead(result) },
        () => { if (active && seq === current) setRead({ status: 'offline', checkedAt: Date.now() }) }
      ).finally(() => { if (active && seq === current) setChecking(false) })
    }
    check()
    const timer = setInterval(check, 30000)
    return () => { active = false; clearInterval(timer) }
  }, [rpc, spaceId, id, nodeId, healthUrl, refresh])
  return <article className="external-app-card" data-testid={'external-app-' + id}>
    <header><strong>{app.name}</strong><code>{nodeId}</code></header>
    {(healthUrl || app.resourceHints) && <div className="external-app-metadata">
      {healthUrl && <span data-status={read?.status} className="external-app-health">
        {read ? t(`Toolkit.${read.status}`) : t('Toolkit.probing')}</span>}
      {app.resourceHints && <span>{app.resourceHints}</span>}
      {read?.queue !== undefined && <span>{t('Toolkit.queue', { count: read.queue })}</span>}
      {read?.vram && <span>{read.vram}</span>}
    </div>}
    {app.sshForwardHint && <details><summary>{t('Toolkit.forward')}</summary>
      <div className="toolkit-line"><code>{app.sshForwardHint}</code><CopyButton text={app.sshForwardHint}/></div></details>}
    <div className="external-app-actions"><a href={app.launchUrl} rel="noopener noreferrer" target="_blank">{t('Toolkit.open')}</a>
      <CopyButton text={app.launchUrl}/>{healthUrl && <button type="button" disabled={checking} onClick={() => setRefresh(v => v + 1)}>{t('Toolkit.probe')}</button>}</div>
  </article>
}

function MediaShelf({ outputs }: { outputs: WatchedMedia[] }) {
  return <section className="toolkit-media"><h3>{t('Toolkit.media')}</h3>
    {!outputs.length && <p className="muted">{t('Toolkit.noOutput')}</p>}
    <ul>{outputs.map(file => <li key={file.id} data-testid="watched-output">
      {file.thumbnail && <img src={file.thumbnail} alt="" />}
      <span><b>{file.relativePath}</b><small>{file.nodeId} · v{file.revision} · SHA {file.digest.slice(0,8)}</small></span>
    </li>)}</ul>
  </section>
}

export function WorkspaceToolkits({ view = 'tools', ...context }: ToolkitContext & { tabId: string; view?: 'media' | 'tools' }) {
  const { available, data, error } = useWorkspaceToolkits(context)
  if (!available) return null
  if (!data) return error ? <p role="alert">{error}</p> : null
  if (view === 'media') return <MediaShelf outputs={data.outputs}/>
  const enabled = data.bundles.filter(b => data.enabled.includes(b.id))
  const apps = data.apps.filter(a => enabled.some(b => b.externalAppIds.includes(a.id)))
  return <section className="workspace-toolkits" data-testid="workspace-toolkits">
    <header className="toolkit-heading"><h3>{t('Toolkit.bundles')}</h3>
      <button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'tools')}>{t('Toolkit.catalog')}</button></header>
    {data.bundles.length ? <div className="toolkit-pills">{data.bundles.map(bundle =>
      <button type="button" key={bundle.id} data-testid={'toolkit-pill-' + bundle.id} aria-pressed={data.enabled.includes(bundle.id)}
        onClick={() => void perform(rpc => rpc.call('toolkits.mount', { ...context, id: bundle.id, enabled: !data.enabled.includes(bundle.id) }))}>{bundle.name}</button>
    )}</div> : <p className="muted">{t('Toolkit.noBundles')}</p>}
    {context.conversationId && data.bundles.length > 0 && <small>{t('Toolkit.nextAttach')}</small>}
    <details className="toolkit-scope"><summary>{t('Toolkit.activeTools', { count: data.tools.filter(item => item.active).length })}</summary>
      <ScopedToolCatalog tools={data.tools}/></details>
    {apps.map(app => <AppServiceCard key={app.id} app={app}/>)}
    {(apps.some(app => app.watchDirectory) || data.outputs.length > 0) && <MediaShelf outputs={data.outputs}/>}
  </section>
}
