import { expect, it } from 'vitest'
import { WorkflowAgentSpec } from './workflow'
import { rpcSchemas } from './rpc'

it('resolves omitted workflow agent routing to the local host and prompts before editing', () => {
  const agent = WorkflowAgentSpec.parse({})
  expect(agent.agent).toBe('auto')
  expect(agent.hostNodeId).toBe('local')
  expect(agent.permissionMode).toBe('ask')
  expect(agent.leaseNodeIds).toEqual([])
})

it('keeps capability limits on the wire when saving an agent step', () => {
  const workflow = (agent: unknown) => rpcSchemas['workflows.save'].params.safeParse({
    id: 'review', name: 'Review', steps: [{ kind: 'agent', key: 'inspect', title: 'Inspect', agent }]
  })
  expect(workflow({ agent: 'codex', permissionMode: 'readOnly' }).success).toBe(true)
  expect(workflow({ agent: 'unknown' }).success).toBe(false)
  expect(workflow({ permissionMode: 'unsafe' }).success).toBe(false)
  expect(workflow({ resourceIds: ['unknown-resource'] }).success).toBe(false)
})
