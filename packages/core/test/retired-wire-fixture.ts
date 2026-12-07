import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RPC_ERROR, type RpcMethod, type RpcParams } from '@conclave/protocol'
import { afterEach, beforeEach, expect } from 'vitest'
import { openCore } from './core-rpc-fixture'

export const legacyId = '11223344-0000-4000-8000-000000000001'
export const scope = { spaceId: 'default' }
export const ref = { id: legacyId }
export const scopedRef = { ...scope, ...ref }
export const binding = { runId: legacyId, stepRunId: legacyId, conversationId: legacyId, peerId: 'reviewer' }
export const legacyWorkflow: RpcParams<'workflows.save'> = {
  ...scope, id: 'report', name: 'Report',
  steps: [{ kind: 'gate', key: 'review', title: 'Review', gate: { prompt: 'Review report' } }]
}
export const legacyMatter = { ...scopedRef, title: 'Historical matter', stage: 'new' }
export const legacyRun = { ...scope, matterId: legacyId, workflowId: legacyWorkflow.id, requestId: 'request-1' }

export const retiredError = (reason: string) => ({
  jsonrpc: '2.0', id: 1, error: { code: RPC_ERROR.rejected, message: reason, data: { reason } }
})

export function retiredWireFixture() {
  let home: string
  let core: ReturnType<typeof openCore>
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'conclave-retired-wire-'))
    mkdirSync(path.join(home, 'attachments'))
    core = openCore(home)
  })
  afterEach(async () => {
    try { await core.close() }
    finally { rmSync(home, { recursive: true, force: true }) }
  })
  return {
    get home() { return home }, get db() { return core.db }, get file() { return core.file },
    raw: (method: string, params: unknown) => core.frame(method, params),
    live: <M extends RpcMethod>(method: M, params: RpcParams<M>) => core.rpc(method, params),
    async call<M extends RpcMethod>(method: M, params: RpcParams<M>, ...tables: string[]) {
      const snapshot = () => tables.map(table => core.db.prepare(`SELECT * FROM ${table}`).all())
      const before = snapshot()
      const sessions = [...core.daemon.sessions.keys()]
      const frame = await core.frame(method, params)
      expect(snapshot()).toEqual(before)
      expect([...core.daemon.sessions.keys()]).toEqual(sessions)
      return frame
    }
  }
}
