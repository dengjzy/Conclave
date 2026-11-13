import { getLocale, t, tr } from '../i18n'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { AgentKind, IMAGE_MIME_TYPES, type TaskImage } from '@conclave/protocol'
import { dismissError, perform, selectTask, setNewTaskOpen, useActiveSpace, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { PRIMARY_KEY_LABEL, hasPrimaryModifier } from '../shortcut-keys'
import { AgentQuotaHint, useRecommendation } from './AgentQuota'
import { DependencyPicker } from './DependencyPicker'
import { ProjectPicker } from './ProjectPicker'
import { ImageStrip } from './ImageStrip'
import { ImageViewer } from './ImageViewer'
import { imageFilesOf, uploadImageFiles } from '../attachment-images'
import { CloseIcon, MaximizeIcon, MoreIcon, RestoreIcon } from './icons'
import { Popover } from './Popover'
import { ChatPicker } from './ChatPicker'
import { executorOptions } from './TaskExecutorPicker'
import { MarkdownEditor } from './MarkdownEditor'

function PaperclipIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m7.3 11.9 5.2-5.2a2.3 2.3 0 0 1 3.3 3.3l-6.6 6.6a4 4 0 0 1-5.7-5.7l6.7-6.7a1.7 1.7 0 0 1 2.4 2.4l-6.6 6.6" />
    </svg>
  )
}

export function NewTaskDialog() {
  const tasks = useCore((s) => s.tasks)
  const connected = useCore((s) => s.connection === 'connected')
  const error = useCore((s) => s.error)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const ids = useId()
  // Opened on a task already begun (the board's quick add), it goes on from there.
  const { space, template } = useActiveSpace()
  const [draft] = useState(() => useCore.getState().newTaskDraft)
  const [title, setTitle] = useState(draft?.title ?? '')
  const [repos, setRepos] = useState<string[]>(() => [...(draft?.repos ?? space.projectPaths)])
  const [agent, setAgent] = useState<AgentKind | null>(() => (draft ? draft.agent : space.defaultAgent))
  const [triage, setTriage] = useState(false)
  const [customFields, setCustomFields] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const field of template.fields) {
      if (field.default !== undefined) initial[field.key] = field.default
    }
    return initial
  })
  const installed = useInstalledAgents()
  const recommended = useRecommendation(installed)?.agent ?? null
  const [dependsOn, setDependsOn] = useState<string[]>([])
  const [details, setDetails] = useState('')
  // The details editor holds its own text; a new key starts it empty for the next task.
  const [detailsKey, setDetailsKey] = useState(0)
  const [images, setImages] = useState<TaskImage[]>([])
  const [uploading, setUploading] = useState(0)
  const [viewing, setViewing] = useState<number | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [createMore, setCreateMore] = useState(false)
  const [lastCreated, setLastCreated] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const rpc = useCore((state) => state.rpc)
  const canAutoRun = rpc?.features.includes('flows') ?? false
  const hasProject = repos.length > 0
  const [autoRun, setAutoRun] = useState(true)
  // State lags a render behind; the ref stops a double press from creating twice.
  const submitting = useRef(false)
  const canSubmit = title.trim() !== '' && connected && !busy && uploading === 0

  // Images go up as soon as they are added; the task only names them on creation.
  const addImages = async (files: File[]) => {
    setUploading((count) => count + files.length)
    const added = await uploadImageFiles(files)
    setUploading((count) => count - files.length)
    setImages((current) => [...current, ...added.filter((image) => !current.some((each) => each.id === image.id))])
  }

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
    }
    // showModal focuses the first focusable element (the close button); React's
    // autoFocus never sets the attribute it would honor instead.
    titleInput.current?.focus()
    dismissError()
    return () => element?.close()
  }, [])

  const close = () => setNewTaskOpen(false)

  async function submit() {
    if (!canSubmit || submitting.current) {
      return
    }
    submitting.current = true
    setBusy(true)
    dismissError()
    const task = await perform((rpc) =>
      rpc.call('tasks.create', {
        title: title.trim(),
        details: details.trim() ? details : undefined,
        spaceId: space.id,
        triage,
        ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
        repos,
        dependsOn,
        agent,
        images: images.map(({ id, name }) => ({ id, name }))
      })
    )
    submitting.current = false
    setBusy(false)
    if (!task) {
      return
    }
    if (!triage && hasProject && autoRun && canAutoRun) {
      await perform((rpc) => rpc.call('flows.start', { id: task.id }))
    }
    if (createMore) {
      // Keep repos and agent: a batch of tasks usually shares them.
      setTitle('')
      setDetails('')
      setDetailsKey((key) => key + 1)
      setDependsOn([])
      setImages([])
      setLastCreated(task.title)
      titleInput.current?.focus()
    } else {
      selectTask(task.id)
      close()
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && hasPrimaryModifier(event)) {
      event.preventDefault()
      void submit()
    }
  }

  // The dialog element itself is only hit on the backdrop; its content fills it.
  const onBackdrop = (event: MouseEvent) => {
    if (event.target === dialog.current) {
      close()
    }
  }

  return (
    <dialog
      ref={dialog}
      className="modal new-task-dialog"
      data-expanded={expanded || undefined}
      aria-labelledby={`${ids}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={onKeyDown}
      onClick={onBackdrop}
      onPaste={(event) => {
        const files = imageFilesOf(event.clipboardData)
        if (files.length > 0) {
          event.preventDefault()
          void addImages(files)
        }
      }}
      onDragOver={(event) => event.dataTransfer.types.includes('Files') && event.preventDefault()}
      onDrop={(event) => {
        const files = imageFilesOf(event.dataTransfer)
        if (files.length > 0) {
          event.preventDefault()
          void addImages(files)
        }
      }}
    >
      <div className="modal-body new-task-body">
        <header className="new-task-header">
          <div className="new-task-breadcrumb">
            <span>Conclave</span>
            <span className="new-task-breadcrumb-separator" aria-hidden="true">›</span>
            <h2 id={`${ids}-heading`}>{t('NewTaskDialog.createdManually')}</h2>
          </div>
          <div className="new-task-window-actions">
            <button type="button" className="icon-button" aria-label={expanded ? t('NewTaskDialog.restoreWindow') : t('NewTaskDialog.expandWindow')} onClick={() => setExpanded((value) => !value)}>
              {expanded ? <RestoreIcon /> : <MaximizeIcon />}
            </button>
            <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={close}>
              <CloseIcon />
            </button>
          </div>
        </header>

        <div className="new-task-editor">
          <input
            ref={titleInput}
            className="new-task-title"
            aria-label={t('NewTaskDialog.taskTitle')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              // ⌘↵ is handled by the dialog; composing Enter only commits the IME input.
              if (e.key === 'Enter' && !hasPrimaryModifier(e) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submit()
              }
            }}
            placeholder={t('NewTaskDialog.taskTitle')}
            maxLength={200}
          />
          <MarkdownEditor
            key={detailsKey}
            className="new-task-details"
            value=""
            onChange={setDetails}
            onSubmit={() => void submit()}
            label={t('NewTaskDialog.taskDetails')}
            hint={t('NewTaskDialog.addDetailsMarkdownSupported')}
          />
          {template.fields.length > 0 && (
            <div className="workbench-custom-fields">
              {template.fields.map((field) => {
                const fieldLabel =
                  getLocale() === 'en' && field.translations?.en?.label ? field.translations.en.label : field.label
                const val = customFields[field.key] ?? ''
                return (
                  <label key={field.key} className="workbench-custom-field">
                    <span className="settings-field-label">{fieldLabel}</span>
                    {field.type === 'select' ? (
                      <select
                        className="input"
                        value={val}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [field.key]: e.target.value }))}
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
                        value={val}
                        placeholder={field.placeholder ?? ''}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      />
                    ) : (
                      <input
                        className="input"
                        type={field.type === 'url' ? 'url' : 'text'}
                        value={val}
                        placeholder={field.placeholder ?? ''}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      />
                    )}
                  </label>
                )
              })}
            </div>
          )}
        </div>

        {(images.length > 0 || uploading > 0) && (
          <div className="new-task-images">
            <ImageStrip
              images={images}
              uploading={uploading}
              onOpen={setViewing}
              onRemove={(id) => setImages((current) => current.filter((image) => image.id !== id))}
            />
          </div>
        )}

        <div className="new-task-properties">
          <ProjectPicker
            projects={repos.map((repoPath) => ({ path: repoPath, worktreePath: null }))}
            onChange={setRepos}
            compact
          />
          <span className="new-task-agent-chip">
            <ChatPicker
              label={t('NewTaskDialog.assignee')}
              value={agent ?? 'auto'}
              placeholder={t('NewTaskDialog.autoAgent')}
              options={[{ value: 'auto', label: t('NewTaskDialog.autoAgent'), description: t('NewTaskDialog.autoAgentDescription') }, ...executorOptions(installed, recommended).filter((option) => option.value !== '')]}
              size="large"
              placement="below"
              onChange={(value) => {
                if (value === 'auto') { setAgent(null); return }
                const parsed = AgentKind.safeParse(value)
                setAgent(parsed.success ? parsed.data : null)
              }}
            />
          </span>
          <span className="menu-anchor">
            <button type="button" className="new-task-property-chip" aria-label={t('NewTaskDialog.moreOptions')} aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)}>
              <MoreIcon />
            </button>
            {moreOpen && (
              <Popover label={t('NewTaskDialog.moreTaskOptions')} onClose={() => setMoreOpen(false)}>
                <div className="new-task-more-content">
                  <span className="modal-label">{t('NewTaskDialog.dependencies')}</span>
                  <DependencyPicker taskId={null} dependsOn={dependsOn} onChange={setDependsOn} />
                  {agent && <AgentQuotaHint agent={agent} />}
                </div>
              </Popover>
            )}
          </span>
          {dependsOn.length > 0 && <span className="new-task-dependency-count">{tr('NewTaskDialog.dependencies_1266', { value1: dependsOn.length })}</span>}
        </div>
        {viewing !== null && images.length > 0 && (
          <ImageViewer
            images={images}
            index={Math.min(viewing, images.length - 1)}
            onIndex={setViewing}
            onClose={() => setViewing(null)}
            onRename={(id, name) => setImages((current) => current.map((image) => (image.id === id ? { ...image, name } : image)))}
          />
        )}

        {/* The app's toast renders below the modal's top layer, so errors show here instead. */}
        {error && (
          <p className="modal-error" role="alert">
            {error}
          </p>
        )}

        <footer className="modal-footer new-task-footer">
          <button type="button" className="new-task-attach" aria-label={t('ChatImages.addImages')} title={t('NewTaskDialog.addImagesOrPasteOrDragThemHere')} onClick={() => imageInput.current?.click()}>
            <PaperclipIcon />
          </button>
          <input
            ref={imageInput}
            type="file"
            hidden
            multiple
            accept={IMAGE_MIME_TYPES.join(',')}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = ''
              if (files.length > 0) void addImages(files)
            }}
          />
          <span className="new-task-footer-spacer" />
          <label className="switch">
            <input type="checkbox" role="switch" checked={triage} onChange={(e) => setTriage(e.target.checked)} />
            <span className="switch-track" aria-hidden="true" />
            <span>{t('Omnibar.triageMode', { triage: t('Triage.tab') })}</span>
          </label>
          {!triage && !hasProject && <span className="muted modal-created">{t('NewTaskDialog.backlogHint')}</span>}
          {!triage && hasProject && canAutoRun && <label className="switch new-task-auto-run"><input type="checkbox" role="switch" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} /><span className="switch-track" aria-hidden="true" /><span>{t('NewTaskDialog.autoRun')}</span></label>}
          <label className="switch">{tr('NewTaskDialog.createMore', { value1: <input type="checkbox" role="switch" checked={createMore} onChange={(e) => setCreateMore(e.target.checked)} />, value2: <span className="switch-track" aria-hidden="true" /> })}</label>
          {createMore && lastCreated && <span className="muted modal-created">{tr('NewTaskDialog.created', { lastCreated: lastCreated })}</span>}
          <button type="button" className="button primary modal-submit" disabled={!canSubmit} onClick={() => void submit()}>{!hasProject ? tr('NewTaskDialog.saveToBacklog', { value1: <kbd>{PRIMARY_KEY_LABEL}↵</kbd> }) : autoRun && canAutoRun ? t('NewTaskDialog.createAndRun') : tr('NewTaskDialog.createTask', { value1: <kbd>{PRIMARY_KEY_LABEL}↵</kbd> })}</button>
        </footer>
      </div>
    </dialog>
  )
}
