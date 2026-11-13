import { useEffect, useMemo, useState } from 'react'
import { type MonthlyDigestResult, type Task, spaceIdOf } from '@conclave/protocol'
import { perform, selectTask, useActiveSpace, useCore } from '../core-store'
import { defaultAgent } from '../default-agent'
import { t } from '../i18n'
import { currentInstalledAgents } from '../installed-agents'
import { dayAndTime } from '../labels'
import { archivedTasksForSpace } from '../workbench-filter'
import { deferredStartSupported, openWithFirstMessage, startOptions } from './ConversationActions'
import { ArchiveIcon, CommitIcon, CopyIcon, ReopenIcon, SparkIcon } from './icons'
import { projectNames } from './ProjectPicker'

function currentMonthKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

function monthOfTask(task: Task): string {
  const d = new Date(task.completedAt ?? task.updatedAt)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function AgendaDigestView() {
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const rpc = useCore((s) => s.rpc)
  const { space } = useActiveSpace()
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthKey)
  const [remoteDigest, setRemoteDigest] = useState<MonthlyDigestResult | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const spaceDoneTasks = useMemo(
    () =>
      Object.values(tasks)
        .filter((task) => spaceIdOf(task) === space.id && task.status === 'done')
        .sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)),
    [tasks, space.id]
  )

  const archivedTasks = useMemo(
    () => archivedTasksForSpace(Object.values(tasks), space.id),
    [tasks, space.id]
  )

  const localMonths = useMemo(() => {
    const months = new Set<string>([currentMonthKey()])
    for (const task of spaceDoneTasks) {
      months.add(monthOfTask(task))
    }
    for (const m of remoteDigest?.months ?? []) {
      months.add(m)
    }
    return [...months].sort((a, b) => b.localeCompare(a))
  }, [spaceDoneTasks, remoteDigest])

  useEffect(() => {
    if (!rpc || !rpc.features.includes('task-archive')) return
    let active = true
    void rpc
      .call('tasks.monthlyDigest', { spaceId: space.id, month: selectedMonth })
      .then((result) => {
        if (active) setRemoteDigest(result)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [rpc, space.id, selectedMonth, spaceDoneTasks.length, archivedTasks.length])

  const monthItems = useMemo(
    () => spaceDoneTasks.filter((task) => monthOfTask(task) === selectedMonth),
    [spaceDoneTasks, selectedMonth]
  )

  const remoteBucket = remoteDigest?.bucket.month === selectedMonth ? remoteDigest.bucket : null
  const completedCount = remoteBucket?.totalDone ?? monthItems.length
  const archivedCount = remoteBucket?.totalArchived ?? monthItems.filter((item) => item.archivedAt != null).length
  const totalCommits =
    remoteBucket?.totalCommits ??
    monthItems.reduce(
      (sum, item) => sum + (item.deliverables?.repos.reduce((acc, r) => acc + r.commitCount, 0) ?? 0),
      0
    )
  const sourceAndRepoSpan = useMemo(() => {
    const channels = new Set<string>()
    const repos = new Set<string>()
    for (const item of monthItems) {
      channels.add(item.source?.name ?? 'Local')
      for (const r of item.repos) repos.add(r.path)
    }
    return `${channels.size} / ${repos.size}`
  }, [monthItems])

  const buildFallbackLedger = (): string => {
    const lines = [
      `# ${space.name} · ${selectedMonth}`,
      '',
      `- ${t('Archive.kpiCompleted')}: ${completedCount}`,
      `- ${t('Archive.kpiCommits')}: ${totalCommits}`,
      ''
    ]
    for (const item of monthItems) {
      const commits = item.deliverables?.repos.reduce((acc, r) => acc + r.commitCount, 0) ?? 0
      const src = item.source ? `[${item.source.name} ${item.source.key}](${item.source.url}) ` : ''
      lines.push(`- **${item.title}** ${src}${commits > 0 ? `(${commits} commits)` : ''}`)
      if (item.resolutionSummary) {
        lines.push(`  - ${item.resolutionSummary}`)
      }
    }
    return lines.join('\n')
  }

  const ledgerMarkdown = remoteBucket?.markdown || buildFallbackLedger()

  const copyLedger = async () => {
    await navigator.clipboard.writeText(ledgerMarkdown).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const startAiReport = async () => {
    const agent = space.defaultAgent ?? defaultAgent(tasks, conversations) ?? currentInstalledAgents()[0] ?? null
    if (!agent || busy) return
    setBusy(true)
    try {
      const deferred = deferredStartSupported()
      const created = await perform((conn) =>
        conn.call('conversations.create', {
          agent,
          spaceId: space.id,
          projectPaths: [...space.projectPaths],
          ...(deferred ? { deferStart: true } : {}),
          ...startOptions(),
          ...(space.modelProvider ? { modelProvider: space.modelProvider } : {})
        })
      )
      if (created) {
        await openWithFirstMessage(created, `${t('Archive.aiPromptPrefix')}${ledgerMarkdown}`, [], deferred)
      }
    } finally {
      setBusy(false)
    }
  }

  const toggleArchive = async (task: Task) => {
    await perform((conn) =>
      conn.call('tasks.archive', { ids: [task.id], archived: task.archivedAt == null })
    )
  }

  return (
    <div className="agenda-digest-view" aria-label={t('Archive.tab')}>
      <header className="agenda-digest-toolbar">
        <label className="agenda-digest-month-pick">
          <span className="muted">{t('Archive.monthLabel')}</span>
          <select
            className="input"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
          >
            {localMonths.map((month) => (
              <option key={month} value={month}>
                {month}
              </option>
            ))}
          </select>
        </label>
        <span className="task-board-spacer" />
        <button
          type="button"
          className="button"
          disabled={monthItems.length === 0}
          onClick={() => void copyLedger()}
        >
          <CopyIcon />
          {copied ? t('Archive.copiedLedger') : t('Archive.copyLedger')}
        </button>
        <button
          type="button"
          className="button primary"
          disabled={monthItems.length === 0 || busy}
          onClick={() => void startAiReport()}
        >
          <SparkIcon />
          {t('Archive.generateAiReport')}
        </button>
      </header>

      <div className="agenda-digest-kpis">
        <div className="agenda-kpi-card">
          <span className="agenda-kpi-label">{t('Archive.kpiCompleted')}</span>
          <strong className="agenda-kpi-value">{completedCount}</strong>
        </div>
        <div className="agenda-kpi-card">
          <span className="agenda-kpi-label">{t('Archive.kpiCommits')}</span>
          <strong className="agenda-kpi-value">{totalCommits}</strong>
        </div>
        <div className="agenda-kpi-card">
          <span className="agenda-kpi-label">{t('Archive.kpiArchived')}</span>
          <strong className="agenda-kpi-value">{archivedCount}</strong>
        </div>
        <div className="agenda-kpi-card">
          <span className="agenda-kpi-label">{t('Archive.kpiSources')}</span>
          <strong className="agenda-kpi-value">{sourceAndRepoSpan}</strong>
        </div>
      </div>

      <section className="agenda-tracked-section">
        <h3 className="agenda-section-heading">
          {t('Archive.monthItemsHeading', { month: selectedMonth, count: monthItems.length })}
        </h3>
        {monthItems.length === 0 ? (
          <p className="agenda-tracked-empty muted">{t('Archive.emptyMonth')}</p>
        ) : (
          <ul className="inbox-list">
            {monthItems.map((item) => {
              const commitTotal = item.deliverables?.repos.reduce((acc, r) => acc + r.commitCount, 0) ?? 0
              const reposLabel = projectNames(item.repos.map((r) => r.path))
              return (
                <li key={item.id} className="inbox-row agenda-digest-row">
                  <div className="inbox-row-text" onClick={() => selectTask(item.id)}>
                    <div className="inbox-row-meta">
                      {item.source && <span className="task-tag mono">{`${item.source.name} · ${item.source.key}`}</span>}
                      {reposLabel && <span>{reposLabel}</span>}
                      {commitTotal > 0 && (
                        <span className="task-tag">
                          <CommitIcon />
                          {t('Archive.commitsCount', { count: commitTotal })}
                        </span>
                      )}
                      {item.archivedAt != null && <span className="task-tag">{t('Archive.archivedBadge')}</span>}
                      <span>{dayAndTime(item.completedAt ?? item.updatedAt)}</span>
                    </div>
                    <div className="inbox-row-title">{item.title}</div>
                    {item.resolutionSummary && <p className="muted agenda-digest-summary">{item.resolutionSummary}</p>}
                  </div>
                  <div className="inbox-row-actions">
                    <button type="button" className="button ghost" onClick={() => void toggleArchive(item)}>
                      {item.archivedAt != null ? <ReopenIcon /> : <ArchiveIcon />}
                      {item.archivedAt != null ? t('Archive.unarchiveTask') : t('Archive.archiveTask')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {archivedTasks.length > 0 && (
        <section className="agenda-tracked-section">
          <h3 className="agenda-section-heading">
            {t('Archive.archivedListHeading', { count: archivedTasks.length })}
          </h3>
          <ul className="inbox-list">
            {archivedTasks.map((item) => (
              <li key={item.id} className="inbox-row agenda-digest-row">
                <div className="inbox-row-text" onClick={() => selectTask(item.id)}>
                  <div className="inbox-row-meta">
                    {item.source && <span className="task-tag mono">{`${item.source.name} · ${item.source.key}`}</span>}
                    <span>{dayAndTime(item.archivedAt ?? item.updatedAt)}</span>
                  </div>
                  <div className="inbox-row-title">{item.title}</div>
                </div>
                <div className="inbox-row-actions">
                  <button type="button" className="button ghost" onClick={() => void toggleArchive(item)}>
                    <ReopenIcon />
                    {t('Archive.unarchiveTask')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
