import { expect, it } from 'vitest'
import { upgradeFrom } from '../test/migration-fixture'

it('upgrades v63 with conversation_native_sessions.artifacts', () => {
  expect(upgradeFrom(63, 'conversation_native_sessions')).toContain('artifacts')
})

it('upgrades v64 with task_contracts.task_id', () => {
  expect(upgradeFrom(64, '_legacy_task_contracts')).toContain('task_id')
})

it('upgrades v65 with flows.id', () => {
  expect(upgradeFrom(65, '_legacy_flows')).toContain('id')
})

it('upgrades v66 with ideas.id', () => {
  expect(upgradeFrom(66, '_legacy_ideas')).toContain('id')
})

it('upgrades v67 with conversations.mcp_servers', () => {
  expect(upgradeFrom(67, 'conversations')).toContain('mcp_servers')
})

it('upgrades v68 with tasks.space_id', () => {
  expect(upgradeFrom(68, '_legacy_tasks')).toContain('space_id')
})

it('upgrades v69 with chat_checkpoints.id', () => {
  expect(upgradeFrom(69, 'chat_checkpoints')).toContain('id')
})

it('upgrades v70 with outbox_effects.lane_key', () => {
  expect(upgradeFrom(70, 'outbox_effects')).toContain('lane_key')
})

it('upgrades v71 with capability_runs.reviewed_at', () => {
  expect(upgradeFrom(71, '_legacy_capability_runs')).toContain('reviewed_at')
})

it('upgrades v72 with workbench_spaces_v2.data_json', () => {
  expect(upgradeFrom(72, 'workbench_spaces_v2')).toContain('data_json')
})
