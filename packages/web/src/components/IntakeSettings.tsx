import { useEffect, useState } from 'react'
import type { IntakeSource } from '@conclave/protocol'
import { openWorkspaceDrawer, perform, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { CopyButton } from './CopyButton'
import { askConfirm } from '../confirm-dialog'

const kinds = ['github', 'gitlab', 'rss', 'webhook'] as const
const names = { github: 'GitHub Issues', gitlab: 'GitLab Issues', rss: 'RSS / Atom', webhook: 'Webhook' }

export function IntakeSettings() {
  const { space } = useActiveSpace()
  return <IntakeCatalog key={space.id} spaceId={space.id} />
}

function IntakeCatalog({ spaceId }: { spaceId: string }) {
  const rpc = useCore(s => s.rpc)
  const triggers = useCore(s => s.triggers)
  const [sources, setSources] = useState<IntakeSource[]>([])
  const [generation, reload] = useState(0)
  const [editing, setEditing] = useState<IntakeSource | 'new' | null>(null)
  const [kind, setKind] = useState<IntakeSource['kind']>('github')
  const [secret, setSecret] = useState<{ id: string; value: string }>()
  const [busy, setBusy] = useState(false)
  const old = editing && editing !== 'new' ? editing : null
  useEffect(() => {
    let ignore = false
    const load = () => void perform(c => c.call('intake.list', { spaceId })).then(rows => { if (!ignore && rows) setSources(rows) })
    load()
    const timer = setInterval(load, 10_000)
    return () => { ignore = true; clearInterval(timer) }
  }, [rpc, spaceId, generation])
  const edit = (source: IntakeSource | 'new') => { setKind(source === 'new' ? 'github' : source.kind); setEditing(source) }
  const refresh = () => reload(v => v + 1)
  return <div className="assembly-stack">
    <section className="assembly-panel">
      <header><h3>{t('Assembly.feeds')}</h3><button type="button" className="button" onClick={() => edit('new')}>{t('Assembly.newSource')}</button></header>
      {editing && <form key={old?.id ?? 'new'} className="assembly-form" onSubmit={async e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        setBusy(true)
        const saved = await perform(c => c.call('intake.save', { spaceId, id: old?.id, revision: old?.revision, kind,
          name: String(form.get('name')), url: kind === 'webhook' ? null : String(form.get('url')),
          intervalMinutes: Number(form.get('interval') ?? 15), enabled: form.has('enabled'), triggerId: String(form.get('triggerId') || '') || null }))
        setBusy(false)
        if (saved) { setEditing(null); refresh() }
      }}>
        <label>{t('Assembly.name')}<input name="name" className="input" required maxLength={100} defaultValue={old?.name} /></label>
        <label>{t('Assembly.type')}<select className="input" value={kind} onChange={e => { const next = kinds.find(k => k === e.target.value); if (next) setKind(next) }}>
          {kinds.map(k => <option key={k} value={k}>{names[k]}</option>)}</select></label>
        {kind !== 'webhook' && <><label>URL<input className="input" type="url" name="url" required defaultValue={old?.url ?? ''} /></label>
          <label>{t('Assembly.interval')}<input name="interval" className="input" type="number" min="1" max="10080" defaultValue={old?.intervalMinutes ?? 15} /></label></>}
        <label>{t('Assembly.trigger')}<select className="input" name="triggerId" defaultValue={old?.triggerId ?? ''}><option value="">{t('Assembly.inboxOnly')}</option>
          {triggers.filter(row => row.enabled && row.spaceId === spaceId).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label><input type="checkbox" name="enabled" defaultChecked={old?.enabled ?? true} /> {t('Assembly.enable')}</label>
        <div className="assembly-actions"><button type="submit" className="button primary" disabled={busy}>{t('Assembly.save')}</button>
          <button type="button" className="button" onClick={() => setEditing(null)}>{t('Assembly.cancel')}</button></div>
      </form>}
      {!sources.length && !editing && <p>{t('Assembly.feedEmpty')}</p>}
      {sources.map(source => <div className="assembly-record" key={source.id}>
        <strong>{source.name}</strong><span>{names[source.kind]} · {source.enabled ? t('Assembly.enabled') : t('Assembly.paused')}</span>
        <code>{source.url ?? location.origin + '/api/intake/' + source.id}</code>
        <span>{t('Assembly.cursor')} {source.cursor ?? '—'} · {source.checkedAt ? new Date(source.checkedAt).toLocaleString() : t('Assembly.unchecked')}</span>
        {source.error && <span role="status">{source.error}</span>}
        {source.kind === 'webhook' && secret?.id === source.id && <div className="assembly-actions"><code>Authorization: Bearer {secret.value}</code><CopyButton text={secret.value} label={t('Assembly.copyKey')} /></div>}
        <div className="assembly-actions"><button className="button" type="button" onClick={() => edit(source)}>{t('Assembly.edit')}</button>
          {source.kind === 'webhook' ? <button type="button" className="button" onClick={async () => {
            if (!await askConfirm({ title: t('Assembly.rotateKey'), message: t('Assembly.rotateHint') })) return
            const key = await perform(c => c.call('intake.webhookKey', { spaceId, id: source.id }))
            if (key) setSecret({ id: source.id, value: key.key })
          }}>{t('Assembly.rotateKey')}</button> : <button type="button" className="button" disabled={busy} onClick={async () => {
            setBusy(true); await perform(c => c.call('intake.check', { spaceId, id: source.id })); setBusy(false); refresh()
          }}>{t('Assembly.poll')}</button>}
          <button type="button" className="link-button" onClick={async () => {
            if (!await askConfirm({ title: t('Assembly.remove'), message: source.name, danger: true })) return
            await perform(c => c.call('intake.remove', { spaceId, id: source.id })); refresh()
          }}>{t('Assembly.remove')}</button></div>
      </div>)}
    </section>
    <section className="assembly-panel"><header><h3>{t('Assembly.triggers')}</h3><button className="button" onClick={() => openWorkspaceDrawer('workflow')}>{t('Assembly.configure')}</button></header>
      {triggers.filter(row => row.spaceId === spaceId).map(row => <div className="assembly-record" key={row.id}><strong>{row.name}</strong>
        <span>{row.source.kind} · {row.enabled ? t('Assembly.enabled') : t('Assembly.paused')}</span></div>)}
      <p>{t('Assembly.echo')}</p></section>
  </div>
}
