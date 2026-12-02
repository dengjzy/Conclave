import { expect, it } from 'vitest'
import { DATABASE_CONNECTOR_EXAMPLE, WORKBENCH_PRESETS } from '@conclave/protocol'
import { roundtripResource, roundtripSpace } from '../test/workflow-roundtrip-fixture'

function verifyPreset(id: string) {
  const preset = WORKBENCH_PRESETS.find((each) => each.id === id)!
  const stored = roundtripSpace({
    name: preset.name,
    templateId: preset.id,
    fields: preset.fields,
    stages: preset.stages
  })
  expect(stored.name).toBe(preset.name)
  expect(stored.templateId).toBe(id)
  expect(stored.fields).toEqual(preset.fields)
  expect(stored.stages).toEqual(preset.stages)
  expect(new Set(stored.stages.map((s) => s.key)).size).toBe(stored.stages.length)
  return stored
}

it('starts the general workspace with editable stages', () => {
  expect(verifyPreset('general').stages.map((s) => s.key)).toEqual(['todo', 'doing', 'done'])
})
it('persists the engineering workspace environment and version fields', () => {
  expect(verifyPreset('engineering').fields.map((f) => f.key)).toEqual(['environment', 'version'])
})
it('persists the editorial workspace publishing fields', () => {
  expect(verifyPreset('content-studio').fields.map((f) => f.key)).toEqual(['channel', 'url'])
})
it('persists the database connector and its tool restrictions independently of any template', () => {
  const resource = roundtripResource({
    kind: 'database',
    uriOrPath: 'sqlite:///studio.sqlite',
    connector: DATABASE_CONNECTOR_EXAMPLE
  })
  expect(resource.kind).toBe('database')
  expect(resource.defaultAccess).toBe('read_only')
  expect(resource.connector).toMatchObject(DATABASE_CONNECTOR_EXAMPLE)
  expect(resource.nodeId).toBe('local')
})
