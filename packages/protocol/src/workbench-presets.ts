import { ResourceConnector } from './resource'
import { WorkbenchField } from './workbench'
import type { WorkbenchSpaceV2 } from './workflow-space'

type WorkbenchPreset = Pick<WorkbenchSpaceV2, 'id' | 'name' | 'stages' | 'fields'>

export const WORKBENCH_PRESETS: readonly WorkbenchPreset[] = [
  {
    id: 'general',
    name: '通用工作台',
    stages: [{ key: 'todo', title: '待处理' }, { key: 'doing', title: '进行中' }, { key: 'done', title: '已完成' }],
    fields: []
  },
  {
    id: 'alos-fw',
    name: 'ALOS FW 工作台',
    stages: [{ key: 'intake', title: '待分析' }, { key: 'build', title: '开发' }, { key: 'verify', title: '验证' }, { key: 'done', title: '已交付' }],
    fields: [
      WorkbenchField.parse({ key: 'board', label: '主板', type: 'text' }),
      WorkbenchField.parse({ key: 'firmware', label: '固件版本', type: 'text' })
    ]
  },
  {
    id: 'content-studio',
    name: '自媒体创作工作台',
    stages: [{ key: 'pitch', title: '选题' }, { key: 'draft', title: '撰稿' }, { key: 'review', title: '审稿' }, { key: 'published', title: '已发布' }],
    fields: [
      WorkbenchField.parse({ key: 'channel', label: '发布渠道', type: 'text' }),
      WorkbenchField.parse({ key: 'url', label: '发布链接', type: 'url' })
    ]
  }
]

// Refers to a user-configured MCP server exposing this read-only reporting tool.
export const DATABASE_CONNECTOR_EXAMPLE: ResourceConnector = {
  mcpServerName: 'reporting-db',
  readOnlyRules: [{ tool: 'list_tables', strictArgs: true, args: {} }]
}
