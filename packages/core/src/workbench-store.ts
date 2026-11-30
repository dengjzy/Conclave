import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  DEFAULT_SPACE_ID,
  GENERAL_TEMPLATE_ID,
  WorkbenchSpace,
  WorkbenchTemplate,
  composeWorkbenchTemplate,
  type AgentKind,
  type PluginInfo,
  type WorkbenchSpaceInput
} from '@conclave/protocol'
import { Rejection } from './rejection'

export const BUILTIN_GENERAL_TEMPLATE: WorkbenchTemplate = {
  templateId: GENERAL_TEMPLATE_ID,
  name: '通用事项工作台',
  nameEn: 'General Agenda Workbench',
  description: '多渠道事项汇总、点子池分拣、外部链接即拉即分析、Agent 协同推进与月度台账归档。',
  descriptionEn: 'Multi-channel agenda tracking, triage pool, instant URL pull-and-analyze, agent execution and monthly digests.',
  icon: 'layers',
  defaultTarget: 'repo',
  fields: [],
  urlMatchers: [
    {
      id: 'github-issue-pr',
      label: 'GitHub Issue / PR',
      pattern: '^https?://[^/]+/[^/]+/[^/]+/(?:issues|pull)/\\d+',
      provider: 'github',
      hint: 'https://github.com/owner/repo/issues/123'
    },
    {
      id: 'gitlab-issue-mr',
      label: 'GitLab Issue / MR',
      pattern: '^https?://[^/]+/.+/-/+(?:issues|merge_requests)/\\d+',
      provider: 'gitlab',
      hint: 'https://gitlab.example.com/group/project/-/issues/42'
    },
    {
      id: 'jira-issue',
      label: 'Jira Issue',
      pattern: '^https?://[^/]+/browse/[A-Z][A-Z0-9_]*-\\d+',
      provider: 'jira',
      hint: 'https://jira.example.com/browse/PROJ-101'
    }
  ],
  workflows: [
    {
      id: 'investigate-root-cause',
      name: '根因定位与方案拆解',
      description: '基于事项快照与关联代码仓进行只读排查，输出根因假设与实施步骤。',
      promptTemplate: '请结合当前事项的背景与外部单据快照，在关联项目中定位相关模块与根因，给出清晰的修复/实施方案与验证步骤。',
      defaultMode: 'plan'
    },
    {
      id: 'summarize-resolution',
      name: '提炼结项摘要',
      description: '总结本次事项的改动要点、风险与验证结果，便于写入月报台账。',
      promptTemplate: '请根据当前事项的对话与代码改动，用 3-5 条精炼要点总结核心交付成果、关键决策与验证结论，方便归档入月度台账。',
      defaultMode: 'plan'
    }
  ],
  publishers: [],
  skillPaths: [],
  pluginId: null,
  builtin: true
}

const SpaceRow = z.object({
  id: z.string(),
  position: z.number(),
  data: z.string(),
  createdAt: z.number(),
  updatedAt: z.number()
})

function makeSpaceId(name: string, existing: Set<string>): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const base = ascii.length >= 2 ? ascii : 'space'
  if (!existing.has(base) && base !== DEFAULT_SPACE_ID) return base
  const suffix = randomUUID().slice(0, 6)
  return `${base}-${suffix}`
}

export interface SpaceDefaults {
  spaceId: string
  spaceName: string
  templateId: string
  defaultAgent: AgentKind | null
  preferredAccount: string | null
  modelProvider: string | null
  mcpServers: string[] | null
  projectPaths: string[]
}

export class WorkbenchStore {
  private readonly db: DatabaseSync
  private pluginList: () => PluginInfo[] = () => []
  private readonly listeners = new Set<() => void>()

  constructor(
    file: string,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON')
    this.ensureDefaultSpace()
  }

  close(): void {
    this.db.close()
  }

  setPluginProvider(provider: () => PluginInfo[]): void {
    this.pluginList = provider
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  notifyChanged(): void {
    for (const listener of this.listeners) listener()
  }

  private ensureDefaultSpace(): void {
    const row = this.db.prepare('SELECT id FROM workbench_spaces WHERE id = ?').get(DEFAULT_SPACE_ID)
    if (row) return
    const at = this.now()
    const space: WorkbenchSpace = WorkbenchSpace.parse({
      id: DEFAULT_SPACE_ID,
      name: '通用工作台',
      icon: 'layers',
      color: null,
      templateId: GENERAL_TEMPLATE_ID,
      defaultAgent: null,
      agentAccounts: {},
      modelProvider: null,
      sourceBindings: null,
      projectPaths: [],
      mcpServers: null,
      privacyBadgeOnly: false,
      createdAt: at,
      updatedAt: at
    })
    this.db
      .prepare('INSERT INTO workbench_spaces (id, position, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(space.id, 0, JSON.stringify(space), at, at)
  }

  listSpaces(): WorkbenchSpace[] {
    this.ensureDefaultSpace()
    const rows = this.db
      .prepare('SELECT id, position, data, created_at AS createdAt, updated_at AS updatedAt FROM workbench_spaces ORDER BY position ASC, created_at ASC')
      .all()
      .map((row) => SpaceRow.parse(row))
    const spaces: WorkbenchSpace[] = []
    for (const row of rows) {
      try {
        const raw: unknown = JSON.parse(row.data)
        const parsed = WorkbenchSpace.parse(raw)
        // Migrate untouched default-space rows seeded before nullable sourceBindings so default keeps showing all channels.
        if (
          parsed.id === DEFAULT_SPACE_ID &&
          Array.isArray(parsed.sourceBindings) &&
          parsed.sourceBindings.length === 0 &&
          parsed.createdAt === parsed.updatedAt
        ) {
          spaces.push({ ...parsed, sourceBindings: null })
        } else {
          spaces.push(parsed)
        }
      } catch {
        // Keep a fallback default entry readable even if JSON was corrupted externally.
        if (row.id === DEFAULT_SPACE_ID) {
          spaces.push(
            WorkbenchSpace.parse({
              id: DEFAULT_SPACE_ID,
              name: '通用工作台',
              templateId: GENERAL_TEMPLATE_ID,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt
            })
          )
        }
      }
    }
    return spaces
  }

  getSpace(id?: string | null): WorkbenchSpace | null {
    const target = id && id.length > 0 ? id : DEFAULT_SPACE_ID
    return this.listSpaces().find((space) => space.id === target) ?? null
  }

  requireSpace(id?: string | null): WorkbenchSpace {
    const space = this.getSpace(id)
    if (!space) throw new Rejection('space-not-found', `Workbench space not found: ${id ?? ''}`)
    return space
  }

  templates(): WorkbenchTemplate[] {
    const list: WorkbenchTemplate[] = [BUILTIN_GENERAL_TEMPLATE]
    const seen = new Set<string>([GENERAL_TEMPLATE_ID])
    for (const plugin of this.pluginList()) {
      if (!plugin.enabled || !plugin.workbench) continue
      if (seen.has(plugin.workbench.templateId)) continue
      seen.add(plugin.workbench.templateId)
      list.push({
        ...plugin.workbench,
        pluginId: plugin.id,
        builtin: false
      })
    }
    return list
  }

  private extensions() {
    return this.pluginList().flatMap((plugin) => plugin.enabled && plugin.workbenchExtension && !plugin.problem
      ? [{ pluginId: plugin.id, contribution: plugin.workbenchExtension }] : [])
  }

  templateFor(space: WorkbenchSpace): WorkbenchTemplate {
    const template = this.templates().find((entry) => entry.templateId === space.templateId) ?? BUILTIN_GENERAL_TEMPLATE
    return composeWorkbenchTemplate(template, space.extensionIds, this.extensions())
  }

  list() {
    return {
      spaces: this.listSpaces(),
      templates: this.templates(),
      extensions: this.extensions()
    }
  }

  defaultsFor(spaceId?: string | null, agent?: AgentKind | null): SpaceDefaults {
    const space = this.getSpace(spaceId) ?? this.requireSpace(DEFAULT_SPACE_ID)
    const resolvedAgent = agent ?? space.defaultAgent ?? null
    const preferredAccount = resolvedAgent ? (space.agentAccounts[resolvedAgent] ?? null) : null
    return {
      spaceId: space.id,
      spaceName: space.name,
      templateId: space.templateId,
      defaultAgent: space.defaultAgent,
      preferredAccount,
      modelProvider: space.modelProvider,
      mcpServers: space.mcpServers,
      projectPaths: [...space.projectPaths]
    }
  }

  save(input: WorkbenchSpaceInput): WorkbenchSpace {
    const spaces = this.listSpaces()
    const existing = input.id ? spaces.find((item) => item.id === input.id) ?? null : null
    if (input.id && !existing) {
      throw new Rejection('space-not-found', `Workbench space not found: ${input.id}`)
    }
    const at = this.now()
    const id = existing ? existing.id : makeSpaceId(input.name, new Set(spaces.map((item) => item.id)))
    if (input.extensionIds?.length) {
      const available = new Set(this.extensions().map((entry) => entry.pluginId))
      if (input.extensionIds.some((key) => !available.has(key) && !existing?.extensionIds?.includes(key))) {
        throw new Rejection('workbench-extension-unavailable')
      }
    }
    const next: WorkbenchSpace = WorkbenchSpace.parse({
      id,
      name: input.name.trim(),
      icon: input.icon !== undefined ? input.icon : (existing?.icon ?? null),
      color: input.color !== undefined ? input.color : (existing?.color ?? null),
      templateId: input.templateId ?? existing?.templateId ?? GENERAL_TEMPLATE_ID,
      extensionIds: input.extensionIds ?? existing?.extensionIds,
      defaultAgent: input.defaultAgent !== undefined ? input.defaultAgent : (existing?.defaultAgent ?? null),
      agentAccounts: input.agentAccounts !== undefined ? input.agentAccounts : (existing?.agentAccounts ?? {}),
      modelProvider: input.modelProvider !== undefined ? input.modelProvider : (existing?.modelProvider ?? null),
      sourceBindings: input.sourceBindings !== undefined ? input.sourceBindings : (existing ? existing.sourceBindings : null),
      projectPaths: input.projectPaths !== undefined ? input.projectPaths : (existing?.projectPaths ?? []),
      mcpServers: input.mcpServers !== undefined ? input.mcpServers : (existing?.mcpServers ?? null),
      privacyBadgeOnly: input.privacyBadgeOnly !== undefined ? input.privacyBadgeOnly : (existing?.privacyBadgeOnly ?? false),
      createdAt: existing?.createdAt ?? at,
      updatedAt: at
    })
    if (existing) {
      this.db
        .prepare('UPDATE workbench_spaces SET data = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(next), at, id)
    } else {
      const maxPosRow = this.db.prepare('SELECT COALESCE(MAX(position), -1) AS maxPos FROM workbench_spaces').get()
      const maxPos = Number(maxPosRow?.maxPos ?? -1)
      this.db
        .prepare('INSERT INTO workbench_spaces (id, position, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, maxPos + 1, JSON.stringify(next), at, at)
    }
    this.notifyChanged()
    return next
  }

  reorder(ids: readonly string[]): void {
    const spaces = this.listSpaces()
    const order = new Map<string, number>()
    ids.forEach((id, idx) => order.set(id, idx))
    const sorted = [...spaces].sort((a, b) => (order.get(a.id) ?? 9999) - (order.get(b.id) ?? 9999))
    const stmt = this.db.prepare('UPDATE workbench_spaces SET position = ? WHERE id = ?')
    this.db.exec('BEGIN')
    try {
      sorted.forEach((space, index) => stmt.run(index, space.id))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.notifyChanged()
  }

  delete(id: string): void {
    if (id === DEFAULT_SPACE_ID) {
      throw new Rejection('cannot-delete-default-space', 'Default workbench space cannot be deleted')
    }
    const existing = this.getSpace(id)
    if (!existing) {
      throw new Rejection('space-not-found', `Workbench space not found: ${id}`)
    }
    this.db.exec('BEGIN')
    try {
      this.db.prepare('UPDATE tasks SET space_id = ? WHERE space_id = ?').run(DEFAULT_SPACE_ID, id)
      this.db.prepare('UPDATE conversations SET space_id = ? WHERE space_id = ?').run(DEFAULT_SPACE_ID, id)
      this.db.prepare('DELETE FROM workbench_spaces WHERE id = ?').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.notifyChanged()
  }
}
