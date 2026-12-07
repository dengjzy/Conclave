import { expect, it } from 'vitest'
import { CORE_FEATURES, rpcSchemas } from './rpc'

it('retains v19 activity and delivery schemas without advertising the retired feature', () => {
  expect(CORE_FEATURES).not.toContain('workspace-activity')
  expect(rpcSchemas['workspace.activity'].params.safeParse({}).success).toBe(false)
  expect(rpcSchemas['workspace.activity'].params.parse({ spaceId: 'a', countsOnly: true })).toEqual({ spaceId: 'a', countsOnly: true })
  expect(rpcSchemas['workspace.delivery'].params.safeParse({ spaceId: '../elsewhere' }).success).toBe(false)
  expect(rpcSchemas['workspace.delivery'].result.parse({ artifacts: [], commits: [] })).toEqual({ artifacts: [], commits: [] })
})
