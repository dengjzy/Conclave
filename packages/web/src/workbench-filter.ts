import {
  DEFAULT_INSTANCE,
  DEFAULT_SPACE_ID,
  GENERAL_TEMPLATE_ID,
  composeWorkbenchTemplate,
  type InstalledWorkbenchExtension,
  spaceIdOf,
  spaceMatchesSource,
  type Conversation,
  type SourceDescriptor,
  type SourceInbox,
  type Task,
  type WorkbenchSpace,
  type WorkbenchTemplate
} from '@conclave/protocol'

export const FALLBACK_GENERAL_TEMPLATE: WorkbenchTemplate = {
  templateId: GENERAL_TEMPLATE_ID,
  pluginId: null,
  builtin: true,
  name: '通用事项工作台',
  nameEn: 'General Agenda Workbench',
  description: '汇聚外部渠道事项、链接即拉即分析、看板推进与归档月报',
  descriptionEn: 'Unify external tracker items, pull-and-analyze URLs, kanban execution, and monthly digests',
  icon: 'layers',
  defaultTarget: 'repo',
  fields: [],
  urlMatchers: [],
  workflows: [],
  publishers: [],
  skillPaths: []
}

export const FALLBACK_DEFAULT_SPACE: WorkbenchSpace = {
  id: DEFAULT_SPACE_ID,
  name: '通用工作台',
  templateId: GENERAL_TEMPLATE_ID,
  icon: 'layers',
  color: null,
  defaultAgent: null,
  agentAccounts: {},
  modelProvider: null,
  projectPaths: [],
  sourceBindings: null,
  mcpServers: null,
  privacyBadgeOnly: false,
  createdAt: 0,
  updatedAt: 0
}

export function resolveActiveSpace(spaces: readonly WorkbenchSpace[], activeSpaceId: string): WorkbenchSpace {
  return (
    spaces.find((space) => space.id === activeSpaceId) ??
    spaces.find((space) => space.id === DEFAULT_SPACE_ID) ??
    spaces[0] ??
    FALLBACK_DEFAULT_SPACE
  )
}

export function resolveSpaceTemplate(
  space: WorkbenchSpace,
  templates: readonly WorkbenchTemplate[],
  extensions: readonly InstalledWorkbenchExtension[] = []
): WorkbenchTemplate {
  return composeWorkbenchTemplate(
    templates.find((template) => template.templateId === space.templateId) ??
    templates.find((template) => template.templateId === GENERAL_TEMPLATE_ID) ??
    FALLBACK_GENERAL_TEMPLATE,
    space.extensionIds,
    extensions
  )
}

export function filterTasksForSpace(tasks: readonly Task[], spaceId: string): Task[] {
  return tasks.filter((task) => spaceIdOf(task) === spaceId)
}

export function activeBoardTasks(tasks: readonly Task[], spaceId: string): Task[] {
  return tasks.filter((task) => spaceIdOf(task) === spaceId && !task.archivedAt && !task.triage)
}

export function triageTasksForSpace(tasks: readonly Task[], spaceId: string): Task[] {
  return tasks
    .filter((task) => spaceIdOf(task) === spaceId && !task.archivedAt && Boolean(task.triage))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function archivedTasksForSpace(tasks: readonly Task[], spaceId: string): Task[] {
  return tasks
    .filter((task) => spaceIdOf(task) === spaceId && task.archivedAt != null)
    .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt))
}

export function filterTaskMapForSpace(
  tasks: Readonly<Record<string, Task>>,
  spaceId: string
): Record<string, Task> {
  const result: Record<string, Task> = {}
  for (const [id, task] of Object.entries(tasks)) {
    if (spaceIdOf(task) === spaceId && !task.archivedAt && !task.triage) {
      result[id] = task
    }
  }
  return result
}

export function filterConversationsForSpace(
  conversations: Readonly<Record<string, Conversation>>,
  spaceId: string
): Record<string, Conversation> {
  const result: Record<string, Conversation> = {}
  for (const [id, conversation] of Object.entries(conversations)) {
    if (spaceIdOf(conversation) === spaceId) {
      result[id] = conversation
    }
  }
  return result
}

export function filterSourcesForSpace(
  sources: readonly SourceDescriptor[] | null,
  space: WorkbenchSpace
): SourceDescriptor[] | null {
  if (sources === null) return null
  return sources.filter((source) => {
    if (source.inbox === false && space.sourceBindings === null) {
      return false
    }
    if (source.instances.length === 0) {
      return spaceMatchesSource(space, source.provider, DEFAULT_INSTANCE)
    }
    return source.instances.some((inst) => spaceMatchesSource(space, source.provider, inst.instance))
  })
}

export function filterInboxesForSpace(
  inboxes: Readonly<Record<string, SourceInbox>>,
  space: WorkbenchSpace
): Record<string, SourceInbox> {
  const result: Record<string, SourceInbox> = {}
  for (const [key, inbox] of Object.entries(inboxes)) {
    if (spaceMatchesSource(space, inbox.provider, inbox.instance)) {
      result[key] = inbox
    }
  }
  return result
}

export function detectOmnibarUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) return null
  try {
    const parsed = new URL(trimmed)
    if (!parsed.hostname) return null
    return parsed.toString()
  } catch {
    return null
  }
}

export type SpaceBadgeSummary = {
  spaceId: string
  runningCount: number
  attentionCount: number
  triageCount: number
  privacyBadgeOnly: boolean
  sampleTitles: string[]
}

export function computeSpaceBadges(
  spaces: readonly WorkbenchSpace[],
  tasks: Readonly<Record<string, Task>>,
  conversations: Readonly<Record<string, Conversation>>
): Record<string, SpaceBadgeSummary> {
  const summaries: Record<string, SpaceBadgeSummary> = {}
  for (const space of spaces) {
    summaries[space.id] = {
      spaceId: space.id,
      runningCount: 0,
      attentionCount: 0,
      triageCount: 0,
      privacyBadgeOnly: space.privacyBadgeOnly,
      sampleTitles: []
    }
  }

  const ensureBucket = (spaceId: string): SpaceBadgeSummary => {
    const existing = summaries[spaceId]
    if (existing) return existing
    const fallback: SpaceBadgeSummary = {
      spaceId,
      runningCount: 0,
      attentionCount: 0,
      triageCount: 0,
      privacyBadgeOnly: false,
      sampleTitles: []
    }
    summaries[spaceId] = fallback
    return fallback
  }

  for (const task of Object.values(tasks)) {
    if (task.archivedAt) continue
    const bucket = ensureBucket(spaceIdOf(task))
    if (task.triage) {
      bucket.triageCount += 1
      continue
    }
    if (task.status === 'running') {
      bucket.runningCount += 1
    }
    if (task.status === 'review' || task.awaitingInput) {
      bucket.attentionCount += 1
      if (!bucket.privacyBadgeOnly && bucket.sampleTitles.length < 3) {
        bucket.sampleTitles.push(task.title)
      }
    }
  }

  for (const conversation of Object.values(conversations)) {
    if (conversation.archivedAt != null || conversation.taskId) continue
    const bucket = ensureBucket(spaceIdOf(conversation))
    const turn = conversation.chat?.turn
    if (turn === 'running') {
      bucket.runningCount += 1
    } else if (turn === 'awaiting') {
      bucket.attentionCount += 1
      if (!bucket.privacyBadgeOnly && bucket.sampleTitles.length < 3) {
        bucket.sampleTitles.push(conversation.title)
      }
    }
  }

  return summaries
}
