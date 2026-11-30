import { t } from '../i18n'
import { setRoutinesOpen, useActiveSpace, useCore, useRoutinesSupported } from '../core-store'
import { CountBadge } from './CountBadge'
import { ClockIcon, SparkIcon } from './icons'
import { hasWorkflowCatalog } from './WorkbenchWorkflows'

// The way to what runs later, at the top of the sidebar beside the overview: the routines, whose
// conversations are kept out of the list below, with how many runs are unread; and the reservations,
// marked when one could not start, as the status bar marks it. Gone on a core without routines.
export function RoutinesEntry() {
  const open = useCore((s) => s.routinesOpen)
  const unread = useCore((s) => s.routines.reduce((sum, routine) => sum + routine.unread, 0))
  // A routine's runs are the routine's, counted above.
  const failed = useCore((s) => s.schedules.filter((run) => run.status === 'failed' && run.target.kind !== 'routine').length)
  const supported = useRoutinesSupported()
  const { space, template } = useActiveSpace()
  const catalog = hasWorkflowCatalog(space, template)
  if (!supported && !catalog) return null
  return (
    <button type="button" className="inbox-entry sidebar-routines" aria-current={open} onClick={() => setRoutinesOpen(true, catalog ? 'workflows' : undefined)}>
      {catalog ? <SparkIcon /> : <ClockIcon />}
      <span>{catalog ? t('Workbench.workflows') : t('RoutinesEntry.scheduled')}</span>
      {!catalog && <CountBadge count={unread} aria-label={t('RoutinesEntry.unreadRuns', { unread: unread })} />}
      {!catalog && failed > 0 && <span className="inbox-entry-alert" role="img" aria-label={t('RoutinesEntry.schedulesFailedToStart', { failed: failed })} title={t('RoutinesEntry.schedulesFailedToStart', { failed: failed })}>!</span>}
    </button>
  )
}
