import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createRpcClient } from './client'
import { RpcRequest } from './rpc'

it('dispatches additive requests and notifications through the version 18 client', async () => {
  const changes: string[] = []
  const id = randomUUID()
  const client = createRpcClient((frame) => {
    const sent = RpcRequest.parse(JSON.parse(frame))
    expect(sent.method).toBe('resources.list')
    queueMicrotask(() => client.receive(JSON.stringify({ jsonrpc: '2.0', id: sent.id, result: [] })))
  })
  client.on('runs.changed', (row) => changes.push(row.runId))
  await expect(client.call('resources.list', { spaceId: 'default' })).resolves.toEqual([])
  client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'runs.changed', params: { runId: id } }))
  expect(changes).toEqual([id])
})
