import type { DeliveryMaterial, DeliveryRecord, DeliveryTarget } from '@conclave/protocol'
import { useEffect, useState } from 'react'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { DeliveryReceiptPanel, targetName } from './DeliveryReceipt'
import './delivery-center.css'

export function DeliveryEditor({ spaceId, matterId, initial, onSaved }: {
  spaceId: string; matterId: string; initial?: DeliveryRecord; onSaved: (record: DeliveryRecord) => void
}) {
  const rpc = useCore(s => s.rpc)
  const matter = useCore(s => s.matters.find(m => m.id === matterId))
  const [targets, setTargets] = useState<DeliveryTarget[]>([])
  const [materials, setMaterials] = useState<DeliveryMaterial[]>([])
  const [selection, setSelection] = useState(initial?.materials.map(i => i.id) ?? [])
  const [body, setBody] = useState(initial?.body ?? '')
  const [targetId, setTargetId] = useState(initial?.target.id ?? '')
  const [publicationId, setPublicationId] = useState(initial?.publicationId ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!rpc) return
    let active = true
    Promise.all([rpc.call('deliveries.targets', { spaceId }), rpc.call('deliveries.materials', { spaceId, matterId })])
      .then(([targets, materials]) => {
        if (!active) return
        setTargets(targets)
        setMaterials(materials)
        const target = targets.find(t => t.id === initial?.target.id) ?? targets[0]
        setTargetId(target?.id ?? '')
        if (!initial) setBody(target?.template || useCore.getState().matters.find(m => m.id === matterId)?.body || '')
      }, e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [rpc, spaceId, matterId, initial])

  const save = async (preview: boolean) => {
    if (!rpc || busy) return
    setBusy(true)
    setError('')
    try {
      const rec = await rpc.call('deliveries.draft', { spaceId, matterId, publicationId: publicationId || undefined,
        targetId, materialIds: selection, body, editing: initial ? { id: initial.id, idempotencyKey: initial.idempotencyKey } : undefined })
      onSaved(preview ? await rpc.call('deliveries.preview', { spaceId, id: rec.id, idempotencyKey: rec.idempotencyKey }) : rec)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  return <form className="ledger-form" data-testid="delivery-editor" onSubmit={e => { e.preventDefault(); void save(true) }}>
    <label>{t('Ledger.target')}<select value={targetId} required onChange={e => {
      const next = targets.find(t => t.id === e.target.value)
      if (!body || body === targets.find(t => t.id === targetId)?.template) setBody(next?.template ?? '')
      setTargetId(e.target.value)
    }}>{targets.map(v => <option key={v.id} value={v.id}>{targetName(v)}{v.account && ' · ' + v.account}</option>)}</select></label>
    {Boolean(matter?.publications.length) && <label>{t('Ledger.publication')}<select value={publicationId} onChange={e => setPublicationId(e.target.value)}>
      <option value="">{t('Ledger.noPlan')}</option>{matter?.publications.map(p => <option key={p.id} value={p.id}>{[p.channel, p.account, p.assetVersion].filter(Boolean).join(' · ')}</option>)}</select></label>}
    <label>{t('Ledger.body')}<textarea rows={4} maxLength={100000} value={body} onChange={e => setBody(e.target.value)}/></label>
    {materials.length > 0 && <fieldset><legend>{t('Ledger.select')}</legend>{materials.map(item => <label key={item.id} className="ledger-check">
      <input type="checkbox" checked={selection.includes(item.id)} onChange={e => setSelection(ids =>
        e.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))}/>{item.title}{item.digest && <code>{item.digest.slice(0, 12)}</code>}
    </label>)}</fieldset>}
    <div className="ledger-actions"><button className="button" type="button" disabled={busy || !targetId} onClick={() => void save(false)}>{t('Ledger.saveDraft')}</button>
      <button className="button primary" data-testid="delivery-preview" disabled={busy || !targetId || !body.trim() && !selection.length}>{t('Ledger.openPreview')}</button></div>
    {error && <p role="alert">{error}</p>}
  </form>
}

export function MatterDeliveryPanel({ spaceId, matterId }: { spaceId: string; matterId: string }) {
  const rpc = useCore(s => s.rpc)
  const revision = useCore(s => s.workflowRevision)
  const [records, setRecords] = useState<DeliveryRecord[]>([])
  const [active, setActive] = useState<DeliveryRecord>()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!rpc?.features.includes('delivery-ledger')) return
    let alive = true
    rpc.call('deliveries.list', { spaceId, matterId }).then(rows => { if (alive) setRecords(rows) }, e => { if (alive) setError(String(e)) })
    return () => { alive = false }
  }, [rpc, spaceId, matterId, revision])
  if (!rpc?.features.includes('delivery-ledger')) return null
  const selected = active?.matterId === matterId && active.spaceId === spaceId ? active : undefined
  return <div className="matter-delivery-panel" data-testid="matter-delivery">
    <header><strong>{t('Ledger.history')}</strong><button className="button" onClick={() => { setActive(undefined); setEditing(true) }}>{t('Ledger.new')}</button></header>
    {error && <p role="alert">{error}</p>}
    {editing ? <DeliveryEditor key={matterId + (selected?.id ?? '')} spaceId={spaceId} matterId={matterId} initial={selected}
      onSaved={record => { setActive(record); setEditing(false) }}/> :
      selected ? <DeliveryReceiptPanel key={selected.id} record={selected} onChange={setActive} onEdit={() => setEditing(true)}/> :
      records.length ? records.map(r => <button className="ledger-inline-row" key={r.id} onClick={() => setActive(r)}>
        {targetName(r.target)} <span>{t(`Ledger.${r.status}`)}</span></button>) : <p className="ledger-muted">{t('Ledger.empty')}</p>}
  </div>
}
