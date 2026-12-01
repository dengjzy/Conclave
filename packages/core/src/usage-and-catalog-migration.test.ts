import { expect, it } from 'vitest'
import { checkArchiveTable } from '../test/migration-fixture'

it('retains usage_automation_log with its at column', () => {
  expect(checkArchiveTable('usage_automation_log', false)).toContain('at')
})

it('retains usage_automation_policies with its scope column', () => {
  expect(checkArchiveTable('usage_automation_policies', false)).toContain('scope')
})

it('retains usage_quota_samples with its at column', () => {
  expect(checkArchiveTable('usage_quota_samples', false)).toContain('at')
})

it('retains usage_rebuilt_stages with its stage column', () => {
  expect(checkArchiveTable('usage_rebuilt_stages', false)).toContain('stage')
})

it('retains usage_records with its file column', () => {
  expect(checkArchiveTable('usage_records', false)).toContain('file')
})

it('retains usage_scan_files with its file column', () => {
  expect(checkArchiveTable('usage_scan_files', false)).toContain('file')
})

it('retains usage_stage_identities with its identity column', () => {
  expect(checkArchiveTable('usage_stage_identities', false)).toContain('identity')
})

it('retains workflows with its definition_json column', () => {
  expect(checkArchiveTable('workflows', false)).toContain('definition_json')
})

it('retains worktree_allocations with its branch column', () => {
  expect(checkArchiveTable('worktree_allocations', false)).toContain('branch')
})

it('retains triggers with its data_json column', () => {
  expect(checkArchiveTable('triggers', false)).toContain('data_json')
})

it('retains matters with its stage column', () => {
  expect(checkArchiveTable('matters', false)).toContain('stage')
})
