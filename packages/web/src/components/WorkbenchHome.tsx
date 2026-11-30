import type { Task, WorkbenchSpace, WorkbenchTemplate } from '@conclave/protocol'
import { openOverview, selectTask, setNewTaskOpen, setOverviewView, useCore, useDashboardSupported } from '../core-store'
import { getLocale, t } from '../i18n'
import { dayAndTime, STATUS_LABEL } from '../labels'
import { workbenchPresentation } from '../workbench-presentation'
import { DashboardPanel } from './DashboardPanel'
import { BookIcon, GaugeIcon, PlusIcon } from './icons'
import { Segmented } from './SettingsControls'
import { StatusIcon } from './StatusIcon'
import { useWorkbenchItems, WorkbenchWorkflows } from './WorkbenchWorkflows'

type HomeLayout = 'operations' | 'editorial'

export function workbenchHomeLabel(layout: HomeLayout) {
  return layout === 'editorial' ? t('Workbench.editorialHome') : t('Workbench.operationsHome')
}

export function WorkbenchHomeEntry({ layout }: { layout: HomeLayout }) {
  const open = useCore((s) => s.overviewOpen && !s.guideOpen)
  return <button type="button" className="inbox-entry overview-entry" aria-current={open}
    onClick={() => { setOverviewView('now'); openOverview() }}>
    {layout === 'editorial' ? <BookIcon /> : <GaugeIcon />}
    <span>{workbenchHomeLabel(layout)}</span>
  </button>
}

function ItemList({ tasks }: { tasks: Task[] }) {
  return <ul className="workbench-home-items">
    {tasks.map((task) => <li key={task.id}>
      <button type="button" onClick={() => selectTask(task.id)}>
        <StatusIcon status={task.status} />
        <span>{task.title}</span>
        <time dateTime={new Date(task.updatedAt).toISOString()}>{dayAndTime(task.updatedAt)}</time>
      </button>
    </li>)}
  </ul>
}

function OperationsBoard({ tasks }: { tasks: Task[] }) {
  return <div className="workbench-operations-board">
    {(['pending', 'running', 'review', 'done'] as const).map((status) => {
      const items = tasks.filter((task) => task.status === status)
      return <section key={status} data-status={status} aria-label={STATUS_LABEL[status]}>
        <h4><StatusIcon status={status} decorative />{STATUS_LABEL[status]}<span>{items.length}</span></h4>
        {items.slice(0, 4).map((task) => <button type="button" key={task.id} onClick={() => selectTask(task.id)}>{task.title}</button>)}
      </section>
    })}
  </div>
}

export function WorkbenchHome({ space, template, layout }: {
  space: WorkbenchSpace; template: WorkbenchTemplate; layout: HomeLayout
}) {
  const tasks = useWorkbenchItems(space.id)
  const chosenPane = useCore((s) => s.overviewView)
  const stats = useDashboardSupported()
  const pane = stats ? chosenPane : 'now'
  const description = (getLocale() === 'en' ? template.descriptionEn : undefined) || template.description
  const label = workbenchHomeLabel(layout)
  const itemsLabel = workbenchPresentation(template).itemsLabel
  return <section className="worktrees-page workbench-home" data-layout={layout} aria-label={label}>
    <header className="worktrees-header">
      <div className="worktrees-heading">
        <h2>{space.name}</h2>
        {description && <p className="muted">{description}</p>}
      </div>
      {stats && <>
        <span id="workbench-home-pane" hidden>{t('OverviewView.overviewContent')}</span>
        <Segmented labelId="workbench-home-pane" value={pane} onChange={setOverviewView}
          options={[{ value: 'now', label }, { value: 'stats', label: t('OverviewView.statistics') }]} />
      </>}
    </header>
    {pane === 'stats' ? <DashboardPanel /> : <div className="workbench-home-body">
      <section className="workbench-home-agenda">
        <header className="workbench-home-section-header">
          <h3>{layout === 'operations' ? itemsLabel : t('Workbench.recentItems')}</h3>
          <button type="button" className="link-button" onClick={() => selectTask(null)}>{t('Workbench.allItems')}</button>
        </header>
        {layout === 'operations' ? <OperationsBoard tasks={tasks} /> : <ItemList tasks={tasks.slice(0, 10)} />}
        {!tasks.length && <p className="muted">{t('Workbench.noTasks')}</p>}
        <button type="button" className="button" onClick={() => setNewTaskOpen(true)}><PlusIcon />{t('SettingsPage.newTask')}</button>
        {layout === 'editorial' && template.publishers.length > 0 && <section className="workbench-publishers">
          <h3>{t('Workbench.publishers')}</h3>
          {template.publishers.map((channel) => <div key={channel.id}>
            <strong>{channel.name}</strong>
            {channel.description && <small>{channel.description}</small>}
          </div>)}
        </section>}
      </section>
      <WorkbenchWorkflows template={template} tasks={tasks} />
    </div>}
  </section>
}
