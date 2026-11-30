import { t } from '../i18n'
import { setRoutinesOpen, useActiveSpace, useCore, useRoutinesSupported, useSchedulesSupported, type RoutinesTab } from '../core-store'
import { RoutinesSection } from './RoutinesSection'
import { SchedulesPanel } from './SchedulesPanel'
import { hasWorkflowCatalog, useWorkbenchItems, WorkbenchWorkflows } from './WorkbenchWorkflows'
import './routines-view.css'

export function RoutinesView() {
  const { space, template } = useActiveSpace()
  const tasks = useWorkbenchItems(space.id)
  const schedulesSupported = useSchedulesSupported()
  const routinesSupported = useRoutinesSupported()
  const chosen = useCore((s) => s.routinesTab)
  const tabs: { value: RoutinesTab; label: string }[] = []
  if (hasWorkflowCatalog(space, template)) tabs.push({ value: 'workflows', label: t('Workbench.workflows') })
  if (routinesSupported) tabs.push({ value: 'routines', label: t('RoutinesView.tabRecurring') })
  if (schedulesSupported) tabs.push({ value: 'schedules', label: t('RoutinesView.tabQueue') })
  const tab = tabs.find((entry) => entry.value === chosen) ?? tabs[0]
  if (!tab) return null
  return (
    <section className="agents-hub">
      {tabs.length > 1 && (
        <nav className="agents-tabs" aria-label={t('RoutinesEntry.scheduled')}>
          <div className="agents-tabs-inner">
            {tabs.map((each) => (
              <button key={each.value} type="button" className="button ghost" aria-pressed={tab.value === each.value} onClick={() => setRoutinesOpen(true, each.value)}>{each.label}</button>
            ))}
          </div>
        </nav>
      )}
      <section className="worktrees-page routines-page" aria-label={tab.label}>
        {tab.value === 'workflows' ? <WorkbenchWorkflows key={space.id} template={template} tasks={tasks} />
          : tab.value === 'schedules' ? <SchedulesPanel /> : <RoutinesSection />}
      </section>
    </section>
  )
}
