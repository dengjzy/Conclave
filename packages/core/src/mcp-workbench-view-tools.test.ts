import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createRpcClient, RpcRequest, rpcSchemas, RPC_ERROR, type RpcConnection, type Conversation } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { createMcpHandler } from './mcp-server'
import { workbenchViewToolsOverCore } from './mcp-workbench-view-tools'
import { Rejection } from './rejection'
import { SavedWorkbenchViews } from './saved-workbench-views'
import { WorkflowCatalog } from './workflow-catalog'
import { requireWorkbenchViewAccess } from './workbench-view-permissions'

const scope = { spaceId: 'default', conversationId: '971be0cf-1f03-412e-af26-36f30bc0012b' }
const conversation: Conversation = {
  id: scope.conversationId, spaceId: scope.spaceId, title: 'Coauthor', titleLocked: false, agent: 'claude', sessionId: null,
  projectPaths: [], workspacePath: '/work', managedWorkspace: false, createdAt: 1, updatedAt: 1
}
const message = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
const updateTool = 'conclave_workbench_view_update'

function reply(views: SavedWorkbenchViews, catalog: WorkflowCatalog, frame: string) {
  const { id, method, params } = RpcRequest.parse(JSON.parse(frame))
  const result = () => {
    switch (method) {
      case 'savedViews.list': {
        const input = rpcSchemas[method].params.parse(params)
        requireWorkbenchViewAccess(input, () => conversation, false)
        return views.list(input.spaceId)
      }
      case 'launchRecipes.list': {
        const input = rpcSchemas[method].params.parse(params)
        requireWorkbenchViewAccess(input, () => conversation, false)
        return views.recipes(input.spaceId)
      }
      case 'workbenchesV2.list': return catalog.spaces()
      case 'savedViews.save': {
        const input = rpcSchemas[method].params.parse(params)
        requireWorkbenchViewAccess(input, () => conversation, true)
        return views.save(input)
      }
      default: throw new Error(`Unexpected request ${method}`)
    }
  }
  try {
    return JSON.stringify({ jsonrpc: '2.0', id, result: result() })
  } catch (error) {
    if (!(error instanceof Rejection)) throw error
    return JSON.stringify({ jsonrpc: '2.0', id, error: { code: RPC_ERROR.rejected, message: error.message, data: { reason: error.reason } } })
  }
}

describe('workbench coauthor tools', () => {
  it('reads and updates a saved view through the optimistic RPC path used by the editor', async () => {
    const db = new DatabaseSync(':memory:')
    try {
      const catalog = new WorkflowCatalog(new CoreDatabase(db).database())
      const changed: string[] = []
      const views = new SavedWorkbenchViews(catalog, spaceId => changed.push(spaceId))
      const client = createRpcClient((frame) => { client.receive(reply(views, catalog, frame)) })
      const connection: RpcConnection = { ...client, features: ['workbench-saved-views'], close() {}, closed: Promise.resolve() }
      const tools = workbenchViewToolsOverCore(work => work(connection), scope, true)
      const handle = createMcpHandler({ preview: async () => {}, workbenchViews: tools })
      const [view] = await client.call('savedViews.list', { spaceId: scope.spaceId })
      if (!view) throw new Error('Missing seeded view')
      const list = await handle(message('tools/call', { name: 'conclave_workbench_view_list' }))
      expect(list?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining(view.id) }] })
      const layout = { kind: 'gallery', coverRatio: '16:9' }
      const update = await handle(message('tools/call', { name: updateTool, arguments: { id: view.id, expectedRevision: view.revision, layout } }))
      expect(update?.result).toMatchObject({ isError: false, content: [{ text: expect.stringContaining('"coverRatio":"16:9"') }] })
      await expect(client.call('savedViews.save', { ...view, expectedRevision: view.revision }))
        .rejects.toMatchObject({ reason: 'saved-view-revision-conflict' })
      const reloaded = await client.call('savedViews.list', { spaceId: scope.spaceId })
      expect(reloaded[0]).toMatchObject({ id: view.id, revision: view.revision + 1, layout })
      expect(changed).toEqual([scope.spaceId])
      const plan = createMcpHandler({ preview: async () => {}, workbenchViews: tools, planOnly: true })
      expect((await plan(message('tools/call', { name: updateTool })))?.error?.code).toBe(-32602)
      expect((await plan(message('tools/list')))?.result).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ name: 'conclave_workbench_view_list', annotations: { readOnlyHint: true } })])
      })
    } finally {
      db.close()
    }
  })

  it('enforces the conversation’s current write permission and space at the Core boundary', () => {
    expect(() => requireWorkbenchViewAccess(scope, () => conversation, true)).not.toThrow()
    expect(() => requireWorkbenchViewAccess({ ...scope, spaceId: 'private' }, () => conversation, false))
      .toThrow('saved-view-space-mismatch')
    const readOnly = () => ({ ...conversation, workspaceReadOnly: true })
    expect(() => requireWorkbenchViewAccess(scope, readOnly, false)).not.toThrow()
    expect(() => requireWorkbenchViewAccess(scope, readOnly, true)).toThrow('saved-view-permission-denied')
    expect(() => requireWorkbenchViewAccess(scope, () => ({ ...conversation, workflowManaged: true }), false))
      .toThrow('saved-view-permission-denied')
  })
})
