import { type DeliveryRecord } from '@conclave/protocol'
import { useEffect, useState } from 'react'
import { useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { DeliveryEditor } from './MatterDeliveryPanel'
import { DeliveryBadge, DeliveryReceiptPanel, targetName } from './DeliveryReceipt'

export function DeliveryCenter({ spaceId }: { spaceId: string }) {
  const rpc = useCore(s => s.rpc)
  const revision = useCore(s => s.workflowRevision)
  const matters = useCore(s => s.matters)
  const [records, setRecords] = useState<DeliveryRecord[]>([])
  const [selected, setSelected] = useState('')
  const [scope, setScope] = useState('all')
  const [period, setPeriod] = useState('week')
  const [target, setTarget] = useState('')
  const [account, setAccount] = useState('')
  const [editor, setEditor] = useState<{ matterId: string; record?: DeliveryRecord }>()
  const [error, setError] = useState('')
  const supported = rpc?.features.includes('delivery-ledger')
  useEffect(() => {
    if (!rpc || !supported) return
    let alive = true
    rpc.call('deliveries.list', { spaceId }).then(rows => {
      if (alive) { setRecords(rows); setError('') }
    }, e => { if (alive) setError(String(e)) })
    return () => { alive = false }
  }, [rpc, supported, revision, spaceId])
  if (!supported) return null
  const days = period === 'week' ? 7 : period === 'month' ? 30 : Infinity
  const visible = records.filter(r => (!target || r.target.name === target) && (!account || r.target.account === account) &&
    Date.now() - r.updatedAt <= days * 86400000 && (scope === 'all' || (scope === 'reconcile' ? r.reconcile : !r.reconcile && r.status === scope)))
  const current = visible.find(r => r.id === selected) ?? visible[0]
  const availableMatters = matters.filter(m => m.spaceId === spaceId && m.archivedAt === null)
  const onSave = (r: DeliveryRecord) => {
    setRecords(previous => [r, ...previous.filter(old => old.id !== r.id)])
    setSelected(r.id)
    setScope('all')
    setTarget('')
    setAccount('')
    setEditor(undefined)
  }
  return <section className="delivery-center" data-testid="delivery-center">
    <header className="ledger-toolbar"><div className="ledger-filters">
      <select aria-label={t('Ledger.time')} value={period} onChange={e => setPeriod(e.target.value)}>
        {(['week', 'month', 'always'] as const).map(key => <option value={key} key={key}>{t(`Ledger.${key}`)}</option>)}</select>
      <select aria-label={t('Ledger.status')} value={scope} onChange={e => setScope(e.target.value)}>
        {(['all', 'draft', 'preview', 'sent', 'verified', 'reconcile', 'failed'] as const).map(key => <option value={key} key={key}>{t(`Ledger.${key}`)}</option>)}</select>
      {records.some(r => r.target.account) && <select aria-label={t('Ledger.account')} value={account} onChange={e => setAccount(e.target.value)}>
        <option value="">{t('Ledger.accounts')}</option>{[...new Set(records.map(r => r.target.account).filter(Boolean))].map(a => <option key={a}>{a}</option>)}</select>}
      <select aria-label={t('Ledger.target')} value={target} onChange={e => setTarget(e.target.value)}><option value="">{t('Ledger.targets')}</option>
        {[...new Set(records.map(r => r.target.name))].map(n => <option key={n}>{n}</option>)}</select>
    </div>
    <button type="button" className="button primary" disabled={!availableMatters.length} data-testid="delivery-new"
      onClick={() => setEditor({ matterId: availableMatters[0]?.id ?? '' })}>{t('Ledger.new')}</button></header>
    {error && <p role="alert">{error}</p>}
    <div className="ledger-columns">
      <div className="ledger-records"><div className="ledger-list-head"><span>{t('Ledger.time')}</span><span>{t('Ledger.titleRow')}</span><span className="ledger-target-column">{t('Ledger.target')}</span><span className="ledger-kind-column">{t('Ledger.kind')}</span><span>{t('Ledger.status')}</span></div>
        {visible.map(r => <button key={r.id} className="ledger-row" data-selected={!editor && current?.id === r.id}
          data-testid={'delivery-row-' + r.id} onClick={() => { setSelected(r.id); setEditor(undefined) }}>
          <time>{new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(r.updatedAt)}</time>
          <span className="ledger-subject"><strong>{r.matterTitle}</strong><small>{r.body || r.materials[0]?.title}</small></span>
          <span className="ledger-target-column">{targetName(r.target)}</span>
          <span className="ledger-kind-column">{t(`Ledger.${r.target.kind}`)}</span>
          <DeliveryBadge record={r}/></button>)}
        {!visible.length && <p className="ledger-muted ledger-empty">{records.length ? t('Ledger.noneFiltered') : t('Ledger.empty')}</p>}
      </div>
      {editor ? <div className="ledger-detail"><header><h3>{t('Ledger.new')}</h3>
        <button className="button" onClick={() => setEditor(undefined)}>{t('Ledger.close')}</button></header>
        <label className="ledger-matter">{t('Ledger.chooseMatter')}<select aria-label={t('Ledger.chooseMatter')} value={editor.matterId} onChange={e => setEditor({ matterId: e.target.value })}>
          {availableMatters.map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>
        <DeliveryEditor key={editor.matterId + (editor.record?.id ?? '')} matterId={editor.matterId} spaceId={spaceId} initial={editor.record} onSaved={onSave}/></div> :
        current && <DeliveryReceiptPanel key={current.id} record={current} onChange={onSave} navigation
          onEdit={() => setEditor({ matterId: current.matterId, record: current })}/>}
    </div>
  </section>
}
