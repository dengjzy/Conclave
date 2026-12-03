import { expect, it } from 'vitest'
import { checkArchiveTable } from '../test/migration-fixture'

it('retains agent_cli_operations with its agent column', () => {
  expect(checkArchiveTable('agent_cli_operations', false)).toContain('agent')
})

it('retains agent_runs with its task_id column', () => {
  expect(checkArchiveTable('agent_runs', false)).toContain('task_id')
})

it('retains artifacts with its digest column', () => {
  expect(checkArchiveTable('artifacts', false)).toContain('digest')
})

it('retains chat_checkpoints with its stage_id column', () => {
  expect(checkArchiveTable('chat_checkpoints', false)).toContain('stage_id')
})

it('retains chat_commands with its name column', () => {
  expect(checkArchiveTable('chat_commands', false)).toContain('name')
})

it('retains chat_turn_stages with its stage_id column', () => {
  expect(checkArchiveTable('chat_turn_stages', false)).toContain('stage_id')
})

it('retains chat_turns with its stage_id column', () => {
  expect(checkArchiveTable('chat_turns', false)).toContain('stage_id')
})

it('retains conversation_deletions with its root_id column', () => {
  expect(checkArchiveTable('conversation_deletions', false)).toContain('root_id')
})

it('retains conversation_messages with its event_key column', () => {
  expect(checkArchiveTable('conversation_messages', false)).toContain('event_key')
})

it('retains conversation_native_sessions with its provider_session_id column', () => {
  expect(checkArchiveTable('conversation_native_sessions', false)).toContain('provider_session_id')
})

it('retains conversation_stages with its chat_offset column', () => {
  expect(checkArchiveTable('conversation_stages', false)).toContain('chat_offset')
})

it('retains conversation_todos with its groups column', () => {
  expect(checkArchiveTable('conversation_todos', false)).toContain('groups')
})

it('retains conversations with its initial_message column', () => {
  expect(checkArchiveTable('conversations', false)).toContain('initial_message')
})

it('retains domain_events with its seq column', () => {
  expect(checkArchiveTable('domain_events', false)).toContain('seq')
})

it('retains git_favorites with its ref column', () => {
  expect(checkArchiveTable('git_favorites', false)).toContain('ref')
})

it('retains known_repos with its path column', () => {
  expect(checkArchiveTable('known_repos', false)).toContain('path')
})

it('retains node_leases with its expires_at column', () => {
  expect(checkArchiveTable('node_leases', false)).toContain('expires_at')
})

it('retains nodes with its transport_json column', () => {
  expect(checkArchiveTable('nodes', false)).toContain('transport_json')
})

it('retains outbox_effects with its process_bound column', () => {
  expect(checkArchiveTable('outbox_effects', false)).toContain('process_bound')
})

it('retains peer_message_artifacts with its message_id column', () => {
  expect(checkArchiveTable('peer_message_artifacts', false)).toContain('message_id')
})

it('retains peer_messages with its idempotency_key column', () => {
  expect(checkArchiveTable('peer_messages', false)).toContain('idempotency_key')
})

it('retains resources with its connector_json column', () => {
  expect(checkArchiveTable('resources', false)).toContain('connector_json')
})

it('retains scheduled_runs with its target column', () => {
  expect(checkArchiveTable('scheduled_runs', false)).toContain('target')
})

it('retains session_imports with its conversation_id column', () => {
  expect(checkArchiveTable('session_imports', false)).toContain('conversation_id')
})

it('retains small_model_jobs with its conversation_id column', () => {
  expect(checkArchiveTable('small_model_jobs', false)).toContain('conversation_id')
})

it('retains small_model_price_versions with its data column', () => {
  expect(checkArchiveTable('small_model_price_versions', false)).toContain('data')
})

it('retains step_runs with its lease_node_ids_json column', () => {
  expect(checkArchiveTable('step_runs', false)).toContain('lease_node_ids_json')
})

it('retains terminal_commands with its id column', () => {
  expect(checkArchiveTable('terminal_commands', false)).toContain('id')
})

it('retains terminal working directories and adds workspace ownership', () => {
  expect(checkArchiveTable('terminals', false)).toEqual(expect.arrayContaining(['cwd', 'space_id']))
})

it('retains work_runs with its request_id column', () => {
  expect(checkArchiveTable('work_runs', false)).toContain('request_id')
})
