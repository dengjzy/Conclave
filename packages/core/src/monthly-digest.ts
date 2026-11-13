import path from 'node:path'
import { spaceIdOf, type MonthlyDigestBucket, type MonthlyDigestResult, type Task } from '@conclave/protocol'

export function formatYearMonth(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

function completedTimestamp(task: Task): number {
  return task.completedAt ?? task.updatedAt
}

function formatShortDate(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

function sourceBucketLabel(task: Task): string {
  if (!task.source) return '本地事项'
  return task.source.name || task.source.provider
}

function projectBucketLabel(task: Task): string {
  const primary = task.repos[0]?.path
  if (!primary) return '无绑定项目'
  return path.basename(primary) || primary
}

function taskCommitCount(task: Task): number {
  return (task.deliverables?.repos ?? []).reduce((sum, repo) => sum + repo.commitCount, 0)
}

function renderDigestMarkdown(
  month: string,
  spaceLabel: string,
  tasks: readonly Task[],
  totalCommits: number,
  bySource: Record<string, number>,
  byProject: Record<string, number>
): string {
  const lines: string[] = [
    `# ${month} 工作台账（${spaceLabel}）`,
    '',
    `- 完成事项：**${tasks.length}** 项`,
    `- 关联提交：**${totalCommits}** 次 Git Commit`
  ]

  const sourceEntries = Object.entries(bySource)
  if (sourceEntries.length > 0) {
    lines.push(`- 来源分布：${sourceEntries.map(([name, count]) => `${name} (${count})`).join(' · ')}`)
  }
  const projectEntries = Object.entries(byProject)
  if (projectEntries.length > 0) {
    lines.push(`- 项目分布：${projectEntries.map(([name, count]) => `${name} (${count})`).join(' · ')}`)
  }

  lines.push('', '## 完成事项明细', '')
  if (tasks.length === 0) {
    lines.push('_本月暂无已完成事项。_')
    return lines.join('\n')
  }

  for (const task of tasks) {
    const date = formatShortDate(completedTimestamp(task))
    const sourceTag = task.source ? `[${task.source.name} ${task.source.key}](${task.source.url}) ` : ''
    const project = task.repos[0]?.path ? ` · 项目 \`${projectBucketLabel(task)}\`` : ''
    const commits = taskCommitCount(task)
    const commitTag = commits > 0 ? ` · ${commits} commits` : ''
    lines.push(`### [${date}] ${sourceTag}${task.title}${project}${commitTag}`)
    if (task.resolutionSummary?.trim()) {
      lines.push(`- **结论摘要**：${task.resolutionSummary.trim()}`)
    } else if (task.details.trim()) {
      const snippet = task.details.trim().replace(/\s+/g, ' ').slice(0, 240)
      lines.push(`- **背景说明**：${snippet}${task.details.trim().length > 240 ? '…' : ''}`)
    }
    const fieldEntries = Object.entries(task.customFields ?? {}).filter(([, v]) => v.trim().length > 0)
    if (fieldEntries.length > 0) {
      lines.push(`- **字段信息**：${fieldEntries.map(([k, v]) => `${k}: ${v}`).join(' · ')}`)
    }
    for (const repo of task.deliverables?.repos ?? []) {
      if (repo.commits.length === 0) continue
      const topCommits = repo.commits.slice(0, 5).map((c) => `\`${c.sha}\` ${c.subject}`).join('；')
      lines.push(`- **代码交付 (${path.basename(repo.path)})**：${topCommits}`)
    }
    for (const pub of task.publications ?? []) {
      const link = pub.url ? ` (${pub.url})` : ''
      lines.push(`- **分发记录**：${pub.channel} [${pub.status}]${link}`)
    }
    lines.push('')
  }

  return lines.join('\n').trimEnd()
}

export function buildMonthlyDigest(
  allTasks: readonly Task[],
  options: { spaceId?: string | null; spaceName?: string; month?: string; now?: number } = {}
): MonthlyDigestResult {
  const now = options.now ?? Date.now()
  const currentMonth = formatYearMonth(now)
  const scoped = options.spaceId
    ? allTasks.filter((task) => spaceIdOf(task) === options.spaceId)
    : allTasks
  const doneTasks = scoped.filter((task) => task.status === 'done')

  const monthSet = new Set<string>([currentMonth])
  for (const task of doneTasks) {
    monthSet.add(formatYearMonth(completedTimestamp(task)))
  }
  const months = [...monthSet].sort((a, b) => b.localeCompare(a))
  const selectedMonth = options.month && /^\d{4}-\d{2}$/.test(options.month) ? options.month : months[0] ?? currentMonth
  if (!months.includes(selectedMonth)) {
    months.push(selectedMonth)
    months.sort((a, b) => b.localeCompare(a))
  }

  const tasks = doneTasks
    .filter((task) => formatYearMonth(completedTimestamp(task)) === selectedMonth)
    .sort((a, b) => completedTimestamp(b) - completedTimestamp(a))

  const bySource: Record<string, number> = {}
  const byProject: Record<string, number> = {}
  let totalCommits = 0
  let totalArchived = 0

  for (const task of tasks) {
    const src = sourceBucketLabel(task)
    bySource[src] = (bySource[src] ?? 0) + 1
    const proj = projectBucketLabel(task)
    byProject[proj] = (byProject[proj] ?? 0) + 1
    totalCommits += taskCommitCount(task)
    if (task.archivedAt != null) totalArchived += 1
  }

  const spaceLabel = options.spaceName ?? (options.spaceId ? options.spaceId : '全部工作台')
  const bucket: MonthlyDigestBucket = {
    month: selectedMonth,
    totalDone: tasks.length,
    totalArchived,
    totalCommits,
    bySource,
    byProject,
    tasks,
    markdown: renderDigestMarkdown(selectedMonth, spaceLabel, tasks, totalCommits, bySource, byProject)
  }

  return {
    months,
    selectedMonth,
    bucket
  }
}
