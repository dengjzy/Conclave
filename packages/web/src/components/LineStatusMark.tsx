import { type LineDisplayStatus } from '../conversation-history'
import { t } from '../i18n'

export function LineStatusMark({ status, animated = false }: { status: LineDisplayStatus; animated?: boolean }) {
  const label = t(`LineStatus.${status}`)
  return animated && status === 'running'
    ? <span className="line-running-dots" role="img" aria-label={label} title={label}><i /><i /><i /><i /></span>
    : <span className="line-status-dot" data-status={status} role="img" aria-label={label} title={label} />
}
