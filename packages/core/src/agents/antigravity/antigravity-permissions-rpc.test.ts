import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { PROTOCOL_VERSION, type RpcParams } from '@conclave/protocol'
import { openCore } from '../../../test/core-rpc-fixture'

it('preserves the meaning of Auto from older RPC clients across a Core restart', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'conclave-permissions-'))
  let core = openCore(home)
  try {
    const hello = await core.rpc('system.hello', { protocolVersion: PROTOCOL_VERSION })
    expect(hello.features).toContain('antigravity-client-bypass')
    const create: RpcParams<'conversations.create'> = { agent: 'antigravity', projectPaths: [], permissionMode: 'bypass', allowBypass: true, deferStart: true }
    const legacy = await core.rpc('conversations.create', create)
    const explicit = await core.rpc('conversations.create', { ...create, clientBypass: true })
    expect(legacy.chatOptions?.permissionMode).toBe('auto')
    expect(explicit.chatOptions?.permissionMode).toBe('bypass')

    await core.close()
    core = openCore(home)
    expect((await core.rpc('conversations.configuration', { id: legacy.id })).permissionMode).toBe('auto')
    expect((await core.rpc('conversations.configuration', { id: explicit.id })).permissionMode).toBe('bypass')
  } finally {
    await core.close()
    await rm(home, { recursive: true, force: true })
  }
})
