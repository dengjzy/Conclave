import { useState, type FormEvent } from 'react'
import type { Task } from '@conclave/protocol'
import { timeAgo } from '../conversation-state'
import { perform, selectConversation, selectTask, useActiveSpace, useCore } from '../core-store'
import { defaultAgent } from '../default-agent'
import { t } from '../i18n'
import { currentInstalledAgents } from '../installed-agents'
import { detectOmnibarUrl } from '../workbench-filter'
import { startOptions } from './ConversationActions'
import { ExternalIcon, LinkIcon, MergeIcon, PlayIcon, SparkIcon, TrashIcon } from './icons'

export function AgendaTriagePanel({
  items,
  triageLabel,
  onPromoted
}: {
  items: readonly Task[]
  triageLabel: string
  onPromoted?: (taskId: string) => void
}) {
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const { space } = useActiveSpace()
  const [input, setInput] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [merging, setMerging] = useState(false)
  const [mergeTitle, setMergeTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const now = Date.now()

  const detectedUrl = detectOmnibarUrl(input)
  const chosenAgent = space.defaultAgent ?? defaultAgent(tasks, conversations) ?? currentInstalledAgents()[0] ?? null

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((each) => each !== id) : [...prev, id]))
  }

  const capture = async (event?: FormEvent) => {
    event?.preventDefault()
    const trimmed = input.trim()
    if (!trimmed || busy) return
    setBusy(true)
    try {
      if (detectedUrl) {
        const imported = await perform((rpc) =>
          rpc.call('sources.importUrl', {
            url: detectedUrl,
            spaceId: space.id,
            triage: true,
            agent: chosenAgent,
            repos: [...space.projectPaths]
          })
        )
        if (imported) setInput('')
      } else {
        const created = await perform((rpc) =>
          rpc.call('tasks.create', {
            title: trimmed.slice(0, 200),
            spaceId: space.id,
            triage: true,
            repos: [...space.projectPaths],
            agent: chosenAgent
          })
        )
        if (created) setInput('')
      }
    } finally {
      setBusy(false)
    }
  }

  const investigateUrlNow = async () => {
    if (!detectedUrl || !chosenAgent || busy) return
    setBusy(true)
    try {
      const opened = await perform((rpc) =>
        rpc.call('sources.investigateUrl', {
          url: detectedUrl,
          agent: chosenAgent,
          spaceId: space.id,
          projectPaths: [...space.projectPaths],
          ...startOptions()
        })
      )
      if (opened) {
        setInput('')
        useCore.setState((s) => ({ conversations: { ...s.conversations, [opened.id]: opened } }))
        selectConversation(opened.id)
      }
    } finally {
      setBusy(false)
    }
  }

  const promoteOne = async (task: Task) => {
    if (busy) return
    setBusy(true)
    try {
      const promoted = await perform((rpc) =>
        rpc.call('tasks.promoteTriage', {
          ids: [task.id]
        })
      )
      if (promoted) {
        setSelectedIds((prev) => prev.filter((each) => each !== task.id))
        onPromoted?.(promoted.id)
        selectTask(promoted.id)
      }
    } finally {
      setBusy(false)
    }
  }

  const submitMerge = async (event: FormEvent) => {
    event.preventDefault()
    if (selectedIds.length < 2 || busy) return
    setBusy(true)
    try {
      const promoted = await perform((rpc) =>
        rpc.call('tasks.promoteTriage', {
          ids: selectedIds,
          ...(mergeTitle.trim() ? { mergeTitle: mergeTitle.trim() } : {})
        })
      )
      if (promoted) {
        setSelectedIds([])
        setMerging(false)
        setMergeTitle('')
        onPromoted?.(promoted.id)
        selectTask(promoted.id)
      }
    } finally {
      setBusy(false)
    }
  }

  const removeOne = async (id: string) => {
    if (busy) return
    setBusy(true)
    try {
      await perform((rpc) => rpc.call('tasks.delete', { id }))
      setSelectedIds((prev) => prev.filter((each) => each !== id))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="agenda-triage-panel" aria-label={triageLabel}>
      <form className="agenda-triage-capture" onSubmit={(e) => void capture(e)}>
        <input
          className="input agenda-triage-input"
          value={input}
          disabled={busy}
          maxLength={400}
          placeholder={t('Triage.quickPlaceholder')}
          onChange={(e) => setInput(e.target.value)}
        />
        {detectedUrl && chosenAgent && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void investigateUrlNow()}
          >
            <SparkIcon />
            {t('Omnibar.pullAndAnalyze')}
          </button>
        )}
        <button type="submit" className="button primary" disabled={busy || !input.trim()}>
          {t('Triage.capture')}
        </button>
      </form>

      {selectedIds.length > 0 && (
        <div className="agenda-triage-batch">
          <span className="muted">{t('Triage.selectedCount', { count: selectedIds.length })}</span>
          {selectedIds.length >= 2 && !merging && (
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => setMerging(true)}
            >
              <MergeIcon />
              {t('Triage.mergeSelected', { count: selectedIds.length })}
            </button>
          )}
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={() => {
              setSelectedIds([])
              setMerging(false)
            }}
          >
            {t('ConfirmDialog.cancel')}
          </button>
        </div>
      )}

      {merging && selectedIds.length >= 2 && (
        <form className="agenda-triage-merge-form" onSubmit={(e) => void submitMerge(e)}>
          <input
            className="input"
            value={mergeTitle}
            maxLength={200}
            placeholder={t('Triage.mergeTitlePlaceholder')}
            onChange={(e) => setMergeTitle(e.target.value)}
          />
          <button type="submit" className="button primary" disabled={busy}>
            {t('Triage.confirmMerge')}
          </button>
        </form>
      )}

      {items.length === 0 ? (
        <p className="agenda-tracked-empty muted">{t('Triage.empty')}</p>
      ) : (
        <ul className="inbox-list agenda-triage-list">
          {items.map((item) => {
            const checked = selectedIds.includes(item.id)
            return (
              <li key={item.id} className="inbox-row agenda-triage-row" data-checked={checked || undefined}>
                <label className="agenda-triage-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelect(item.id)}
                  />
                </label>
                <div className="inbox-row-text" onClick={() => selectTask(item.id)}>
                  <div className="inbox-row-meta">
                    {item.source && (
                      <a
                        className="inbox-key"
                        href={item.source.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <LinkIcon />
                        {`${item.source.name} · ${item.source.key}`}
                        <ExternalIcon />
                      </a>
                    )}
                    <span>{timeAgo(item.updatedAt, now)}</span>
                  </div>
                  <div className="inbox-row-title">{item.title}</div>
                </div>
                <div className="inbox-row-actions">
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void promoteOne(item)}
                  >
                    <PlayIcon />
                    {t('Triage.promote')}
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('ConfirmDialog.delete')}
                    disabled={busy}
                    onClick={() => void removeOne(item.id)}
                  >
                    <TrashIcon />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
