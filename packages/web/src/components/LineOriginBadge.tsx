import type { LineOrigin } from '@conclave/protocol'
import { selectConversation, setSelectedChild, useCore } from '../core-store'
import { t } from '../i18n'

function safeWebUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

export function ExternalUrl({ value, label = value }: { value: string; label?: string }) {
  const href = safeWebUrl(value)
  return href ? <a href={href} target="_blank" rel="noreferrer">{label}</a> : <span>{label}</span>
}

export function openLineCaller(id: string) {
  setSelectedChild(id, null)
  selectConversation(id)
}

function LineCaller({ id, label }: { id: string; label?: string }) {
  const caller = useCore(s => s.conversations[id])
  return <button type="button" className="link-button line-origin-link" onClick={() => openLineCaller(id)}>
    {t('LineBridge.fromLine', { title: caller?.title ?? label ?? id.slice(0, 8) })}
  </button>
}

export function LineOriginBadge({ origin }: { origin: LineOrigin }) {
  if (origin.source === 'conclave://line' && origin.externalId) return <LineCaller id={origin.externalId} label={origin.label} />
  const label = origin.label ?? origin.externalId ?? origin.source
  return <span className="muted line-origin-badge" title={label}>
    {origin.url ? <ExternalUrl value={origin.url} label={label} /> : label}
  </span>
}
