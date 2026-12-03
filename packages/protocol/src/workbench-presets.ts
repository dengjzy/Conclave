import { ResourceConnector } from './resource'
import { DEFAULT_MATTER_KIND } from './matter'
import { WorkbenchField } from './workbench'
import type { WorkbenchSpaceV2 } from './workflow-space'

type WorkbenchPreset = Pick<WorkbenchSpaceV2, 'id' | 'name' | 'stages' | 'fields'> & { defaultMatterKind?: string }

export const WORKBENCH_PRESETS: readonly WorkbenchPreset[] = [
  {
    id: 'general',
    name: '通用工作台',
    stages: [{ key: 'todo', title: '待处理' }, { key: 'doing', title: '进行中' }, { key: 'done', title: '已完成' }],
    fields: []
  },
  {
    id: 'engineering',
    name: '工程研发工作台',
    stages: [{ key: 'intake', title: '待分析' }, { key: 'build', title: '开发中' }, { key: 'verify', title: '验证中' }, { key: 'done', title: '已完成' }],
    fields: [
      WorkbenchField.parse({ key: 'environment', label: '目标环境', type: 'text' }),
      WorkbenchField.parse({ key: 'version', label: '版本', type: 'text' })
    ]
  },
  {
    id: 'content-studio',
    name: '自媒体创作工作台',
    defaultMatterKind: 'topic',
    stages: [{ key: 'pitch', title: '选题' }, { key: 'draft', title: '撰稿' }, { key: 'review', title: '审稿' }, { key: 'published', title: '已发布' }],
    fields: [
      WorkbenchField.parse({ key: 'channel', label: '发布渠道', type: 'text' }),
      WorkbenchField.parse({ key: 'url', label: '发布链接', type: 'url' })
    ]
  }
]

export function defaultMatterKind(templateId?: string): string {
  return WORKBENCH_PRESETS.find((preset) => preset.id === templateId)?.defaultMatterKind ?? DEFAULT_MATTER_KIND
}

// Refers to a user-configured MCP server exposing this read-only reporting tool.
export const DATABASE_CONNECTOR_EXAMPLE: ResourceConnector = {
  mcpServerName: 'reporting-db',
  readOnlyRules: [{ tool: 'list_tables', strictArgs: true, args: {} }]
}
