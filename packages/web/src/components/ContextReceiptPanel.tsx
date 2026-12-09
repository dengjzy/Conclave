import { RPC_ERROR, RpcError, type ContextReceipt, type RpcConnection } from '@conclave/protocol'
import { useEffect, useState } from 'react'
import { getLocale, t } from '../i18n'
import { ChevronRightIcon } from './icons'

export function ContextReceiptRows({ receipt }: { receipt: ContextReceipt | null }) {
  if (!receipt?.items.length) return <p className="inspector-empty muted">{t('ContextReceipt.empty')}</p>
  const items = receipt.items.toSorted((a, b) => a.source.localeCompare(b.source))
  const number = new Intl.NumberFormat(getLocale())
  return (
    <details className="inspector-fold context-receipt">
      <summary className="inspector-row">
        <span className="chat-tool-chevron" aria-hidden="true"><ChevronRightIcon /></span>
        <span className="inspector-row-label">{t('ContextReceipt.summary')}</span>
        <span className="inspector-pill">{items.length}</span>
      </summary>
      <table className="context-receipt-table">
        <thead><tr>
          <th scope="col">{t('ContextReceipt.source')}</th>
          <th scope="col">{t('ContextReceipt.delivery')}</th>
          <th scope="col">{t('ContextReceipt.size')}</th>
          <th scope="col">{t('ContextReceipt.hash')}</th>
          <th scope="col">{t('ContextReceipt.status')}</th>
        </tr></thead>
        <tbody>{items.map((item, index) => (
          <tr key={index}>
            <td>
              <span className="context-receipt-source">{t(`ContextReceipt.source.${item.source}`)}</span>
              {item.source !== 'peer-cli' && item.source !== 'role-instructions' && item.source !== 'conclave-mcp' && <span className="context-receipt-label">{item.label}</span>}
            </td>
            <td>{t(`ContextReceipt.delivery.${item.delivery}`)}</td>
            <td className="mono">{t('ContextReceipt.bytes', { bytes: number.format(item.bytes) })}</td>
            <td className="mono">{item.sha256 ?? t('ContextReceipt.noHash')}</td>
            <td>{t(`ContextReceipt.load.${item.load}`)}</td>
          </tr>
        ))}</tbody>
      </table>
    </details>
  )
}

export function ContextReceiptPanel({ rpc, id, updatedAt, refresh }: { rpc: RpcConnection; id: string; updatedAt: number; refresh: number }) {
  const [receipt, setReceipt] = useState<ContextReceipt | null | 'error' | undefined>(undefined)
  useEffect(() => {
    let current = true
    void rpc.call('conversations.contextReceipt', { id }).then(
      (value) => { if (current) setReceipt(value) },
      (error: unknown) => { if (current) setReceipt(error instanceof RpcError && error.code === RPC_ERROR.methodNotFound ? null : 'error') }
    )
    return () => { current = false }
  }, [rpc, id, updatedAt, refresh])
  if (receipt === undefined || receipt === 'error') {
    return <p className="inspector-empty muted" role="status">{t(receipt === 'error' ? 'ContextReceipt.unavailable' : 'ContextReceipt.loading')}</p>
  }
  return <ContextReceiptRows receipt={receipt} />
}
