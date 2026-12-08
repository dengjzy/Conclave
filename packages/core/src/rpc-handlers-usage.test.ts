import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SPACE_ID, type AgentUsage, type UsageWindow } from '@conclave/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openCore } from '../test/core-rpc-fixture'
import { UsageService } from './usage-service'

const nodeScope = { nodeId: 'peer', spaceId: 'peer-workspace' }
const session: UsageWindow = { kind: 'session', model: null, usedPercent: 40, windowMinutes: 300, resetsAt: null }
const monthly: UsageWindow = { ...session, kind: 'monthly', windowMinutes: 43_200 }
const remoteSession: AgentUsage = {
  agent: 'codex', status: 'ok', windows: [session], plan: null, error: null, updatedAt: 0, resetCredits: null
}
const remoteMonthly: AgentUsage = { ...remoteSession, agent: 'cursor', windows: [monthly] }
const methods = ['usage.list', 'usage.refresh'] as const

describe('usage RPC node routing', () => {
  let home: string
  let core: ReturnType<typeof openCore>
  let usage: UsageService

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'conclave-usage-rpc-'))
    usage = new UsageService({ claude: async () => ({ signedIn: true, windows: [session], plan: null }) }, () => {})
    core = openCore(home, { usage, federate: true })
    await core.rpc('workbenchesV2.save', { id: nodeScope.spaceId, name: 'Peer workspace' })
    await core.rpc('nodes.save', {
      id: nodeScope.nodeId, label: 'Peer', transport: { kind: 'core', url: 'http://peer.invalid' }, allowedSpaces: [nodeScope.spaceId]
    })
  })

  afterEach(async () => {
    try { await core.close() }
    finally { rmSync(home, { recursive: true, force: true }) }
  })

  function remoteUsage() {
    if (!core.federation) throw new Error('Expected a federation fixture')
    return vi.spyOn(core.federation, 'onNode').mockResolvedValue([remoteSession, remoteMonthly])
  }

  it.each(methods)('forwards %s to the peer with the requested usage window kinds', async (method) => {
    const forward = remoteUsage()
    const listLocal = vi.spyOn(usage, 'list')
    const refreshLocal = vi.spyOn(usage, 'requestRefresh')

    const windowKinds = ['monthly']
    await expect(core.rpc(method, { ...nodeScope, windowKinds })).resolves.toEqual([remoteMonthly])
    await expect(core.rpc(method, nodeScope)).resolves.toEqual([remoteSession])
    expect(forward).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: nodeScope.nodeId }), method, { windowKinds })
    expect(forward).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: nodeScope.nodeId }), method, { windowKinds: undefined })
    expect(listLocal).not.toHaveBeenCalled()
    expect(refreshLocal).not.toHaveBeenCalled()
  })

  it.each(methods)('rejects %s for a space outside the peer allowlist', async (method) => {
    const forward = remoteUsage()

    await expect(core.frame(method, { ...nodeScope, spaceId: DEFAULT_SPACE_ID })).resolves.toMatchObject({
      error: { data: { reason: 'node-space-forbidden' } }
    })
    expect(forward).not.toHaveBeenCalled()
  })

  it('keeps unscoped and explicitly local requests on the local usage service', async () => {
    const forward = remoteUsage()
    const refreshLocal = vi.spyOn(usage, 'requestRefresh')

    for (const scope of [{}, { nodeId: 'local', spaceId: DEFAULT_SPACE_ID }]) {
      const refreshed = await core.rpc('usage.refresh', scope)
      expect(refreshed).toMatchObject([{ agent: 'claude', windows: [session] }])
      await expect(core.rpc('usage.list', scope)).resolves.toEqual(refreshed)
    }
    expect(refreshLocal).toHaveBeenCalledTimes(2)
    expect(forward).not.toHaveBeenCalled()
  })
})
