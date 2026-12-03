import type { DeliveryRecord } from '@conclave/protocol'
import { useState } from 'react'
import { t } from '../i18n'
import { selectMatter, setSettingsOpen, useCore } from '../core-store'

export const targetName = (target: DeliveryRecord['target']) => target.name === 'Manual' ? t('Ledger.manual') : target.name

export function DeliveryBadge({ record }: { record: DeliveryRecord }) {
  return <span className="ledger-badge" data-status={record.reconcile ? 'reconcile' : record.status}>
    {record.reconcile ? t('Ledger.reconcile') : t(`Ledger.${record.status}`)}
  </span>
}

export function DeliveryReceiptPanel({ record, onChange, onEdit, navigation = false }: {
  record: DeliveryRecord; onChange: (r: DeliveryRecord) => void; onEdit: () => void; navigation?: boolean
}) {
  const rpc = useCore(s => s.rpc)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const route = record.target.route
  const hasSource = useCore(s => s.matters.some(m => m.id === record.matterId && m.spaceId === record.spaceId))
  const receipt = record.receipt
  const address = { spaceId: record.spaceId, id: record.id, idempotencyKey: record.idempotencyKey }
  const mutate = async (action: 'confirm' | 'preview' | 'backfill') => {
    if (!rpc || busy) return
    setBusy(true)
    setError('')
    try {
      const value = action === 'backfill' ? await rpc.call('deliveries.backfill', { ...address, url }) :
        action === 'preview' ? await rpc.call('deliveries.preview', address) : await rpc.call('deliveries.confirm', address)
      onChange(value)
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  const ready = record.status === 'preview' || (record.status === 'failed' && !record.reconcile)
  return <article className="ledger-detail" data-testid="delivery-detail">
    <header><h3>{record.matterTitle}</h3><DeliveryBadge record={record}/></header>
    <dl><dt>{t('Ledger.target')}</dt><dd>{targetName(record.target)}</dd>
      {record.target.account && <><dt>{t('Ledger.account')}</dt><dd>{record.target.account}</dd></>}
      <dt>{t('Ledger.kind')}</dt><dd>{t(`Ledger.${record.target.kind}`)} · {t(`Ledger.${route.mode}`)}</dd>
      {route.mode !== 'archive' && route.url && <><dt>{t('Ledger.endpoint')}</dt><dd><code>{route.url}</code></dd></>}
      {record.archiveDirectory && <><dt>{t('Ledger.folder')}</dt><dd><code>{record.archiveDirectory}</code></dd></>}
      {record.publication && <><dt>{t('Ledger.publication')}</dt><dd>{[record.publication.channel, record.publication.assetVersion].filter(Boolean).join(' · ')}</dd></>}
    </dl>
    {record.body && <p className="ledger-body">{record.body}</p>}
    <h4>{t('Ledger.materials')}</h4>
    {record.materials.length ? record.materials.map(item => <details key={item.id}>
      <summary>{item.title} {item.digest && <code>{item.digest.slice(0, 12)}</code>}</summary><pre>{item.text}</pre>
    </details>) : <p className="ledger-muted">{t('Ledger.noMaterials')}</p>}
    {receipt && <div className="ledger-receipt"><h4>{t('Ledger.receipt')}</h4>
      {receipt.url && <a rel="noreferrer" target="_blank" href={receipt.url}>{receipt.url} ↗</a>}
      {[receipt.commitSha, receipt.externalId, receipt.archivePath].filter(Boolean).map((v, i) => <code key={i}>{v}</code>)}
    </div>}
    <details className="ledger-ids"><summary>{t('Ledger.ids')}</summary><dl>
      <dt>Idempotency-Key</dt><dd><code>{record.idempotencyKey}</code></dd>
      <dt>{t('Ledger.antiEcho')}</dt><dd><code>{record.correlationId}</code></dd></dl></details>
    {record.error && <p className="ledger-muted">{record.error}</p>}
    <div className="ledger-actions">
      {record.status === 'draft' && <button className="button primary" disabled={busy} onClick={() => void mutate('preview')}>{t('Ledger.openPreview')}</button>}
      {ready && route.mode !== 'manual' && <button className="button primary" disabled={busy} data-testid="delivery-confirm" onClick={() => void mutate('confirm')}>{t('Ledger.confirm')}</button>}
      {ready && route.mode === 'manual' && route.url && <a className="button" href={route.url} target="_blank" rel="noreferrer">{t('Ledger.open')}</a>}
      {(record.status === 'preview' || record.status === 'draft') && <button className="button" onClick={onEdit}>{t('Ledger.editDraft')}</button>}
    </div>
    {record.status !== 'draft' && record.status !== 'verified' && <form className="ledger-backfill"
      onSubmit={event => { event.preventDefault(); void mutate('backfill') }}>
      <label>{t('Ledger.receiptUrl')}<input required type="url" pattern="https?://.+" placeholder="https://…" value={url} onChange={e => setUrl(e.target.value)}/></label>
      <button className="button" disabled={busy || !url.trim()}>{t('Ledger.seal')}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {navigation && <footer className="ledger-actions">
      <button className="button" disabled={!hasSource} onClick={() => selectMatter(record.matterId)}>{t('Ledger.goBack')}</button>
      <button className="button" onClick={() => setSettingsOpen(true, 'out')}>{t('Ledger.manage')}</button>
    </footer>}
  </article>
}
