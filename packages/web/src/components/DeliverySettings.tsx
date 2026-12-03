import { DeliveryKind, MANUAL_DELIVERY_TARGET_ID, type DeliveryTarget, type Resource } from '@conclave/protocol'
import { useEffect, useState } from 'react'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'
import { t } from '../i18n'
import './delivery-center.css'

export function DeliverySettings() {
  const spaceId = usePreferences(s => s.activeSpaceId)
  return <Destinations key={spaceId} spaceId={spaceId}/>
}

function Destinations({ spaceId }: { spaceId: string }) {
  const rpc = useCore(s => s.rpc)
  const [targets, setTargets] = useState<DeliveryTarget[]>([])
  const [resources, setResources] = useState<Resource[]>([])
  const [edit, setEdit] = useState<DeliveryTarget | 'new'>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!rpc?.features.includes('delivery-ledger')) return
    let alive = true
    Promise.all([rpc.call('deliveries.targets', { spaceId }), rpc.call('resources.list', { spaceId })]).then(([rows, roots]) => {
      if (alive) { setTargets(rows); setResources(roots.filter(r => r.nodeId === 'local' && r.kind === 'directory' && r.defaultAccess === 'in_place')) }
    }, e => { if (alive) setError(String(e)) })
    return () => { alive = false }
  }, [rpc, spaceId])
  return <section className="delivery-settings" data-testid="delivery-settings"><header><h3>{t('Ledger.out')}</h3>
    <button className="button" onClick={() => setEdit('new')}>{t('Ledger.addTarget')}</button></header>
    {error && <p role="alert">{error}</p>}
    {targets.filter(r => r.id !== MANUAL_DELIVERY_TARGET_ID).map(r => <button key={r.id} className="ledger-inline-row" onClick={() => setEdit(r)}>
      <strong>{r.name}</strong><span>{[t(`Ledger.${r.kind}`), r.account, t(`Ledger.${r.route.mode}`)].filter(Boolean).join(' · ')}</span></button>)}
    {edit && <TargetEditor key={edit === 'new' ? 'new' : edit.id} initial={edit === 'new' ? undefined : edit} resources={resources}
      onCancel={() => setEdit(undefined)} onSave={async input => {
        if (!rpc) return
        const target = await rpc.call('deliveries.saveTarget', { ...input, spaceId })
        setTargets(previous => [...previous.filter(r => r.id !== target.id), target])
        setEdit(undefined)
      }}/>}
    <h4>{t('Ledger.antiEcho')}</h4><p className="ledger-muted">{t('Ledger.antiEchoRule')}</p>
  </section>
}

function TargetEditor({ initial, resources, onSave, onCancel }: {
  initial?: DeliveryTarget; resources: Resource[];
  onSave: (input: Omit<DeliveryTarget, 'id' | 'spaceId'> & { id?: string }) => Promise<void>; onCancel: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [kind, setKind] = useState<DeliveryTarget['kind']>(initial?.kind ?? 'issue_tracker_comment')
  const [mode, setMode] = useState<DeliveryTarget['route']['mode']>(initial?.route.mode ?? 'webhook')
  const [url, setUrl] = useState(initial && initial.route.mode !== 'archive' ? initial.route.url ?? '' : '')
  const [root, setRoot] = useState(initial?.route.mode === 'archive' ? initial.route.resourceId : resources[0]?.id ?? '')
  const [account, setAccount] = useState(initial?.account ?? '')
  const [template, setTemplate] = useState(initial?.template ?? '')
  const [verify, setVerify] = useState(initial?.requireReceipt ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <form className="ledger-form" onSubmit={async e => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const route = mode === 'archive' ? { mode, resourceId: root } : mode === 'webhook' ? { mode, url } : { mode, url: url || undefined }
      await onSave({ id: initial?.id, name, kind, route, account: account || undefined, template, requireReceipt: verify })
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }}>
    <label>{t('Ledger.name')}<input required value={name} maxLength={200} onChange={e => setName(e.target.value)}/></label>
    <label>{t('Ledger.kind')}<select value={kind} onChange={e => setKind(DeliveryKind.parse(e.target.value))}>
      {DeliveryKind.options.map(v => <option key={v} value={v}>{t(`Ledger.${v}`)}</option>)}</select></label>
    <label>{t('Ledger.protocol')}<select value={mode} onChange={e => {
      if (e.target.value === 'manual' || e.target.value === 'webhook' || e.target.value === 'archive') setMode(e.target.value)
    }}>{(['webhook', 'manual', 'archive'] as const).map(v => <option key={v} value={v}>{t(`Ledger.${v}`)}</option>)}</select></label>
    {mode === 'archive' ? <label>{t('Ledger.folder')}<select required value={root} onChange={e => setRoot(e.target.value)}>
      <option value=""/>{resources.map(r => <option key={r.id} value={r.id}>{r.label} · {r.uriOrPath}</option>)}</select></label> :
      <label>{t('Ledger.endpoint')}<input type="url" required={mode === 'webhook'} value={url} placeholder="https://…" onChange={e => setUrl(e.target.value)}/></label>}
    <label>{t('Ledger.account')}<input value={account} maxLength={200} onChange={e => setAccount(e.target.value)}/></label>
    <label>{t('Ledger.template')}<textarea value={template} maxLength={10000} onChange={e => setTemplate(e.target.value)}/></label>
    <label className="ledger-check"><input type="checkbox" checked={verify} onChange={e => setVerify(e.target.checked)}/>{t('Ledger.requireReceipt')}</label>
    {error && <p role="alert">{error}</p>}
    <div className="ledger-actions"><button className="button" type="button" onClick={onCancel}>{t('Ledger.close')}</button>
      <button className="button primary" disabled={busy}>{t('Ledger.save')}</button></div>
  </form>
}
