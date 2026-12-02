import { expect, it } from 'vitest'
import { WORKBENCH_PRESETS, DATABASE_CONNECTOR_EXAMPLE } from './workbench-presets'
import { WorkflowSpaceInput, ResourceInput } from './workflow-rpc'

it('creates independent spaces from the generic preset', () => {
  const [preset] = WORKBENCH_PRESETS
  expect(WorkflowSpaceInput.parse({ ...preset, id: 'other' })).toMatchObject({ id: 'other', stages: preset?.stages, resourceIds: [] })
  expect(preset?.id).toBe('general')
})

it('exposes editable engineering and publishing fields on separate presets', () => {
  expect(WORKBENCH_PRESETS.find(p => p.id === 'engineering')?.fields.map(f => f.key)).toEqual(['environment', 'version'])
  expect(WORKBENCH_PRESETS.find(p => p.id === 'content-studio')?.fields.map(f => f.key)).toEqual(['channel','url'])
})

it('starts each preset with unique stages usable by a new matter', () => {
  for (const preset of WORKBENCH_PRESETS) {
    expect(preset.stages.length).toBeGreaterThan(0)
    expect(new Set(preset.stages.map(s => s.key)).size).toBe(preset.stages.length)
  }
})

it('supplies a read-only database connector on a local resource', () => {
  const resource = ResourceInput.parse({ label: 'Catalog', kind: 'database', uriOrPath: 'catalog.sqlite', defaultAccess: 'read_only', connector: DATABASE_CONNECTOR_EXAMPLE })
  expect(resource.nodeId).toBe('local')
  expect(resource.connector?.readOnlyRules).toEqual([{ tool: 'list_tables', strictArgs: true, args: {} }])
})
