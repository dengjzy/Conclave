import { useMemo, useState } from 'react'
import type { Task, WorkbenchSpace, WorkbenchTemplate } from '@conclave/protocol'
import { selectTask, setNewTaskOpen, useCore, type WorkbenchActionTarget } from '../core-store'
import { t } from '../i18n'
import { activeBoardTasks } from '../workbench-filter'
import { BoltIcon, ChevronDownIcon, SparkIcon } from './icons'
import './workbench-home.css'

export function useWorkbenchItems(spaceId: string) {
  const tasks = useCore((s) => s.tasks)
  return useMemo(() => activeBoardTasks(Object.values(tasks), spaceId)
    .filter((task) => task.status !== 'abandoned')
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)), [tasks, spaceId])
}

export function hasWorkflowCatalog(space: WorkbenchSpace, template: WorkbenchTemplate): boolean {
  return !template.builtin || Boolean(space.extensionIds?.length)
}

type Action = WorkbenchActionTarget & { name: string; description?: string }

export function WorkbenchWorkflows({ template, tasks }: { template: WorkbenchTemplate; tasks: Task[] }) {
  const capabilities = useCore((s) => s.rpc?.features.includes('workbench-capability-runs'))
  const [chosen, setChosen] = useState<string | null>(null)
  const [taskId, setTaskId] = useState('')
  const actions: Action[] = [
    ...template.workflows.map((preset) => ({ kind: 'preset' as const, id: preset.id, name: preset.name, description: preset.description })),
    ...(capabilities ? template.capabilityActions ?? [] : []).map((action) => ({ kind: 'capability' as const, id: action.id, name: action.title }))
  ]
  const selectedTask = tasks.find((task) => task.id === taskId)

  return <section className="workbench-workflows" aria-label={t('Workbench.workflows')}>
    <h3>{t('Workbench.workflows')}</h3>
    {actions.length === 0 && <p className="muted">{t('Workbench.noWorkflows')}</p>}
    {actions.map((action) => {
      const key = `${action.kind}:${action.id}`
      const expanded = key === chosen
      const Icon = action.kind === 'preset' ? SparkIcon : BoltIcon
      return <div className="workbench-workflow" key={key}>
        <button type="button" className="workbench-workflow-toggle" data-workflow={key} aria-expanded={expanded}
          onClick={() => { setChosen(expanded ? null : key); setTaskId('') }}>
          <Icon />
          <span><strong>{action.name}</strong>{action.description && <small>{action.description}</small>}</span>
          <ChevronDownIcon />
        </button>
        {expanded && (tasks.length ? <div className="workbench-workflow-target">
          <select className="input workbench-workflow-task" aria-label={t('Workbench.selectTask')} value={selectedTask?.id ?? ''}
            onChange={(event) => setTaskId(event.target.value)}>
            <option value="">{t('Workbench.selectTask')}</option>
            {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
          <button type="button" className="button workbench-workflow-open" disabled={!selectedTask}
            onClick={() => selectedTask && selectTask(selectedTask.id, { kind: action.kind, id: action.id })}>{t('SourceInboxView.openTask')}</button>
        </div> : <div className="workbench-workflow-target">
          <span className="muted">{t('Workbench.noTasks')}</span>
          <button type="button" className="button" onClick={() => setNewTaskOpen(true)}>{t('SettingsPage.newTask')}</button>
        </div>)}
      </div>
    })}
  </section>
}
