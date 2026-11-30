import { getLocale, localized, t, tr } from '../i18n'
import { useState } from 'react'
import { checkChangePrimary, checkEditProjects, shortTaskId, spaceIdOf, type Task, type WorkbenchWorkflowPreset } from '@conclave/protocol'
import { perform, selectTask, updateTask, useCore, useTaskCancelSupported } from '../core-store'
import { defaultAgent } from '../default-agent'
import { currentInstalledAgents } from '../installed-agents'
import { dayAndTime } from '../labels'
import { saveTaskText, unsavedTaskText, useTaskSaveState, type SaveState } from '../unsaved-edits'
import { resolveActiveSpace, resolveSpaceTemplate } from '../workbench-filter'
import { deferredStartSupported, openWithFirstMessage, startOptions } from './ConversationActions'
import { ArchiveIcon, CommitIcon, PlayIcon, ReopenIcon, SparkIcon } from './icons'
import { MarkdownEditor } from './MarkdownEditor'
import { SourceLink } from './SourceLink'
import { SourceSnapshotCard } from './SourceSnapshotCard'
import { BoardCrumb } from './TaskBoard'
import { TaskAlerts } from './TaskAlerts'
import { FlowPanel } from './FlowPanel'
import { TaskContractPanel } from './TaskContractPanel'
import { CapabilityRuns } from './CapabilityRuns'
import { TaskImages, useImageAdder } from './TaskImages'
import { reopenTask, TaskStatusMenu, TaskSteps, TaskToolbar } from './TaskActions'
import { DependencyPicker, TaskDependents } from './DependencyPicker'
import { ProjectPicker } from './ProjectPicker'
import { TaskStarts } from './TaskStarts'
import { TaskAutoRun } from './TaskAutoRun'

// Drafts are local and saved on blur so a remote update never clobbers typing.
function useDraft(value: string, save: (next: string) => void) {
  const [draft, setDraft] = useState(value)
  return {
    value: draft,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: () => {
      if (draft !== value) {
        save(draft)
      }
    }
  }
}

const SAVE_TEXT: Record<SaveState, string> = localized(() => ({
  saving: t('McpSettingsSection.saving'),
  saved: t('TaskDetail.saved'),
  failed: t('TaskDetail.saveFailedRetriesAutomaticallyAfterCoreReconnects')
}))

function SaveIndicator({ taskId }: { taskId: string }) {
  const state = useTaskSaveState(taskId)
  return state && <span className="save-state" data-state={state} role="status">{SAVE_TEXT[state]}</span>
}

// Why a task was cancelled, and the way back; how many times it was redone, why last, and where the
// earlier goes are kept. From before redoing kept the task: which task a redo came from, or took over.
function Lineage({ task, tasks }: { task: Task; tasks: Record<string, Task> }) {
  const link = (other: Task) => (
    <button type="button" className="link-button" onClick={() => selectTask(other.id)}>
      「{other.title}」
    </button>
  )
  const reopenable = useTaskCancelSupported()
  if (task.status === 'abandoned') {
    const successor = Object.values(tasks).find((other) => other.derivedFrom === task.id)
    return (
      <p className="lineage" data-abandoned="true">{tr('TaskDetail.cancelled', { value1: task.abandonReason ? `：${task.abandonReason}` : '', value2: successor
          ? <>{tr('TaskDetail.continuedByThisWorktreeRemainsOnDisk', { value1: link(successor) })}</>
          : reopenable && <button type="button" className="link-button" onClick={() => void reopenTask(task)}>{t('TaskActions.reopen')}</button> })}</p>
    )
  }
  const last = task.attempts.at(-1)
  if (last) {
    const branches = task.attempts.flatMap((attempt) => attempt.branches.map((kept) => kept.branch))
    return (
      <p className="lineage">{tr('TaskDetail.redoneTimes', { value1: task.attempts.length, value2: last.reason ? t('TaskDetail.lastReason', { value1: last.reason }) : '', value3: branches.length > 0 && <>{tr('TaskDetail.previousChangesAreOnBranch', { value1: <span className="mono">{branches.join('、')}</span> })}</> })}</p>
    )
  }
  const predecessor = task.derivedFrom ? tasks[task.derivedFrom] : undefined
  if (!predecessor) {
    return null
  }
  return (
    <p className="lineage">{tr('TaskDetail.redoneFromAbandoned', { value1: link(predecessor), value2: predecessor.abandonReason ? `：${predecessor.abandonReason}` : '' })}</p>
  )
}

export function TaskDetail({ taskId }: { taskId: string }) {
  const task = useCore((s) => s.tasks[taskId])
  if (!task) {
    return null
  }
  return <TaskDetailBody task={task} />
}

function interpolateWorkflowPrompt(prompt: string, task: Task): string {
  return prompt
    .replaceAll('{{title}}', task.title)
    .replaceAll('{{details}}', task.details)
    .replaceAll('{{url}}', task.source?.url ?? '')
    .replace(/\{\{field\.([a-zA-Z0-9_-]+)\}\}/g, (_m, key: string) => String(task.customFields?.[key] ?? ''))
}

function TaskDetailBody({ task }: { task: Task }) {
  const target = useCore((s) => s.taskAction?.taskId === task.id ? s.taskAction : null)
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const spaces = useCore((s) => s.spaces)
  const templates = useCore((s) => s.templates)
  const archiveSupported = useCore((s) => s.rpc?.features.includes('task-archive') ?? false)
  const space = resolveActiveSpace(spaces, spaceIdOf(task))
  const extensions = useCore((s) => s.extensions)
  const template = resolveSpaceTemplate(space, templates, extensions)
  // Text core has not confirmed yet wins over core's copy, so a failed save stays on screen.
  const title = useDraft(unsavedTaskText(task.id, 'title') ?? task.title, (next) => {
    if (next.trim()) {
      saveTaskText(task.id, 'title', next.trim())
    }
  })
  const resolutionDraft = useDraft(task.resolutionSummary ?? '', (next) => {
    void updateTask(task.id, { resolutionSummary: next.trim() || null })
  })
  const dependents = Object.values(tasks).filter((other) => other.dependsOn.includes(task.id))
  const images = useImageAdder(task.id)
  const canArchive = archiveSupported && (task.archivedAt != null || task.status === 'done' || task.status === 'abandoned')

  const runWorkflowPreset = async (preset: WorkbenchWorkflowPreset) => {
    const chosenAgent =
      task.agent ?? space.defaultAgent ?? defaultAgent(tasks, conversations) ?? currentInstalledAgents()[0] ?? null
    if (!chosenAgent) return
    const deferred = deferredStartSupported()
    const repoPaths = task.repos.length > 0 ? task.repos.map((r) => r.path) : [...space.projectPaths]
    const created = await perform((rpc) =>
      rpc.call('conversations.create', {
        agent: chosenAgent,
        spaceId: space.id,
        projectPaths: repoPaths,
        ...(deferred ? { deferStart: true } : {}),
        ...startOptions(),
        ...(preset.defaultMode ? { permissionMode: preset.defaultMode } : {}),
        ...(space.modelProvider ? { modelProvider: space.modelProvider } : {})
      })
    )
    if (created) {
      await openWithFirstMessage(created, interpolateWorkflowPrompt(preset.promptTemplate, task), [], deferred)
    }
  }

  return (
    <section className="detail task-detail" aria-label={t('NewTaskDialog.taskDetails')} {...images.handlers}>
      <header className="detail-header">
        <BoardCrumb />
        <span className="muted mono">{shortTaskId(task.id)}</span>
        <TaskAlerts task={task} />
        <SourceLink source={task.source} />
        <SaveIndicator taskId={task.id} />
        <TaskToolbar task={task} view="detail" />
      </header>

      <div className="task-detail-layout">
        <div className="task-detail-heading">
          <input className="input title-input" {...title} maxLength={200} aria-label={t('ConversationList.title')} />
          <Lineage task={task} tasks={tasks} />
          <div className="task-detail-actions">
            {task.triage ? (
              <button
                type="button"
                className="button primary"
                onClick={() => void perform((rpc) => rpc.call('tasks.promoteTriage', { ids: [task.id] }))}
              >
                <PlayIcon />
                {t('Triage.promote')}
              </button>
            ) : (
              <TaskSteps task={task} labelled />
            )}
            {canArchive && (
              <button
                type="button"
                className="button"
                onClick={() =>
                  void perform((rpc) => rpc.call('tasks.archive', { ids: [task.id], archived: task.archivedAt == null }))
                }
              >
                {task.archivedAt != null ? <ReopenIcon /> : <ArchiveIcon />}
                {task.archivedAt != null ? t('Archive.unarchiveTask') : t('Archive.archiveTask')}
              </button>
            )}
          </div>
          {template.workflows.length > 0 && (
            <div className="task-detail-workflows" aria-label={t('TaskDetail.workflows')}>
              {template.workflows.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="button"
                  title={preset.description}
                  data-workflow-id={preset.id}
                  autoFocus={target?.kind === 'preset' && target.id === preset.id}
                  onClick={() => void runWorkflowPreset(preset)}
                >
                  <SparkIcon />
                  {preset.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <aside className="task-detail-side" aria-label={t('TaskDetail.taskProperties')}>
          <div className="task-props">
            <TaskStatusMenu task={task} />
          </div>
          <dl className="props">
            <dt>{t('ChatMentionMenu.project')}</dt>
            <dd>
              <ProjectPicker
                projects={task.repos}
                locked={checkEditProjects(task) !== null}
                primaryLocked={checkChangePrimary(task) !== null}
                onChange={(repos) => void updateTask(task.id, { repos })}
              />
            </dd>
            <TaskStarts task={task} />
            <dt>{t('TaskDetail.dependencies')}</dt>
            <dd>
              <DependencyPicker
                taskId={task.id}
                dependsOn={task.dependsOn}
                onChange={(dependsOn) => void updateTask(task.id, { dependsOn })}
              />
              <TaskAutoRun task={task} />
            </dd>
            <dt>{t('FileMarkdown.image')}</dt>
            <dd>
              <TaskImages task={task} uploading={images.uploading} onAddFiles={(files) => void images.add(files)} />
            </dd>
            {template.fields.map((field) => {
              const fieldLabel =
                getLocale() === 'en' && field.translations?.en?.label ? field.translations.en.label : field.label
              const current = task.customFields?.[field.key] ?? field.default ?? ''
              const saveCustomField = (value: string | null) => {
                const next: Record<string, string> = { ...(task.customFields ?? {}) }
                if (value === null || value === '') delete next[field.key]
                else next[field.key] = value
                void updateTask(task.id, { customFields: next })
              }
              return (
                <div key={field.key} className="props-custom-row">
                  <dt>{fieldLabel}</dt>
                  <dd>
                    {field.type === 'select' ? (
                      <select
                        className="input"
                        value={current}
                        onChange={(e) => saveCustomField(e.target.value)}
                      >
                        <option value="">—</option>
                        {(field.options ?? []).map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {getLocale() === 'en' && opt.translations?.en?.label ? opt.translations.en.label : opt.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'textarea' ? (
                      <textarea
                        className="input"
                        rows={2}
                        defaultValue={current}
                        placeholder={field.placeholder ?? ''}
                        onBlur={(e) => saveCustomField(e.target.value.trim())}
                      />
                    ) : (
                      <input
                        className="input"
                        type={field.type === 'url' ? 'url' : 'text'}
                        defaultValue={current}
                        placeholder={field.placeholder ?? ''}
                        onBlur={(e) => saveCustomField(e.target.value.trim())}
                      />
                    )}
                  </dd>
                </div>
              )
            })}
            {dependents.length > 0 && (
              <>
                <dt>{t('TaskDetail.dependents')}</dt>
                <dd>
                  <TaskDependents dependents={dependents} />
                </dd>
              </>
            )}
          </dl>
          <p className="task-detail-created">{tr('TaskDetail.created', { value1: dayAndTime(task.createdAt) })}</p>
        </aside>

        <div className="task-detail-main">
          <SourceSnapshotCard task={task} />
          <CapabilityRuns key={`${task.id}:${template.templateId}`} taskId={task.id} actions={template.capabilityActions}
            focusedActionId={target?.kind === 'capability' ? target.id : undefined} />
          <FlowPanel task={task} inline />

          <MarkdownEditor
            className="task-detail-details"
            value={unsavedTaskText(task.id, 'details') ?? task.details}
            onSave={(next) => saveTaskText(task.id, 'details', next)}
            label={t('TaskDetail.specification')}
            hint={t('TaskDetail.specificationHint')}
          />

          <TaskContractPanel task={task} />

          {(task.status === 'done' || task.deliverables || task.resolutionSummary) && (
            <section className="task-deliverables-panel" aria-label={t('TaskDetail.deliverables')}>
              <h3 className="agenda-section-heading">{t('TaskDetail.deliverables')}</h3>
              <textarea
                className="input task-resolution-input"
                rows={2}
                placeholder={t('TaskDetail.resolutionPlaceholder')}
                {...resolutionDraft}
              />
              {task.deliverables && task.deliverables.repos.length > 0 && (
                <ul className="task-deliverables-repos">
                  {task.deliverables.repos.map((repo) => (
                    <li key={repo.path} className="task-deliverables-repo">
                      <div className="task-deliverables-repo-head">
                        <CommitIcon />
                        <span className="mono">{repo.branch ?? repo.path}</span>
                        <span className="task-tag">{t('Archive.commitsCount', { count: repo.commitCount })}</span>
                      </div>
                      {repo.commits.length > 0 && (
                        <ul className="task-deliverables-commits">
                          {repo.commits.map((c) => (
                            <li key={c.sha}>
                              <code className="mono">{c.sha}</code>
                              <span>{c.subject}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </section>
  )
}
