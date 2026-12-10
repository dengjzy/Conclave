import { describe, expect, it } from 'vitest'
import type { AgentAccounts, Environment } from '@conclave/protocol'
import { wire } from '../test/workbench-fixture'
import { agentCatalogScope } from './agent-models'
import { agentCatalogStateKey, receiveAgentCatalog, requestAgentCatalog, useCore } from './core-store'

const environment = (overrides: Partial<Environment['checks'][number]> = {}): Environment => ({
  checks: [{
    tool: 'antigravity',
    status: 'ok',
    version: '1.5.6',
    path: '/home/user/.local/bin/agy',
    signedIn: false,
    ...overrides
  }],
  checkedAt: 0,
  searchPath: []
})

const catalog = (id: string) => ({ models: [{ id, label: id, description: null, efforts: [], isDefault: true }] })
const method = 'conversations.chatCatalog'

describe('shared agent catalogs', () => {
  it('deduplicates remote requests across local account changes and refetches on a remote CLI change', async () => {
    const { sent, respond, rpc } = wire()
    useCore.setState({ environmentByNode: { dell: environment() } })
    const scope = () => agentCatalogStateKey(useCore.getState(), 'dell', 'antigravity')
    const initial = scope()
    requestAgentCatalog('antigravity', 'dell', 'work')
    useCore.setState({ accounts: accounts('own', true), environment: environment({ version: 'local-upgrade' }) })
    expect(scope()).toBe(initial)
    requestAgentCatalog('antigravity', 'dell', 'work')
    expect(sent.map(frame => frame.params)).toEqual([{ agent: 'antigravity', nodeId: 'dell', spaceId: 'work' }])
    useCore.setState({ environmentByNode: { dell: environment({ version: 'remote-upgrade' }) } })
    expect(scope()).not.toBe(initial)
    requestAgentCatalog('antigravity', 'dell', 'work')
    useCore.setState({ environmentByNode: { dell: environment() } })
    requestAgentCatalog('antigravity', 'dell', 'work')
    useCore.setState({ environmentByNode: { dell: environment({ version: 'remote-upgrade' }) } })
    requestAgentCatalog('antigravity', 'dell', 'work')
    expect(sent).toHaveLength(2)
    respond(method, catalog('new'))
    await expect.poll(() => useCore.getState().agentCatalogStates[scope()]).toBe('ready')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: catalog('old') }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(useCore.getState().agentCatalogs).toEqual({ 'dell:antigravity': catalog('new') })
  })

  it('keeps a pushed catalog ahead of an older reply and available after a failed refresh', async () => {
    const { rpc, sent, respond } = wire()
    const scope = agentCatalogStateKey(useCore.getState(), 'local', 'codex')
    requestAgentCatalog('codex', 'local', 'work')
    receiveAgentCatalog('codex', catalog('pushed'))
    respond(method, catalog('stale'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(useCore.getState().agentCatalogs['local:codex']).toEqual(catalog('pushed'))
    requestAgentCatalog('codex', 'local', 'work', true)
    expect(sent.at(-1)?.params).toEqual({ agent: 'codex', refresh: true })
    rpc.failAll(new Error('disconnected'))
    await expect.poll(() => useCore.getState().agentCatalogStates[scope]).toBe('unavailable')
    expect(useCore.getState().agentCatalogs['local:codex']).toEqual(catalog('pushed'))
  })

  it('ignores replies from a superseded connection', async () => {
    const old = wire()
    requestAgentCatalog('codex', 'local', 'work')
    const current = wire()
    requestAgentCatalog('codex', 'local', 'work')
    current.respond(method, catalog('reconnected'))
    old.respond(method, null)
    const scope = agentCatalogStateKey(useCore.getState(), 'local', 'codex')
    await expect.poll(() => useCore.getState().agentCatalogStates[scope]).toBe('ready')
    expect(useCore.getState().agentCatalogs['local:codex']).toEqual(catalog('reconnected'))
  })
})

const accounts = (activeId: string, signedIn: boolean): AgentAccounts => ({
  accounts: [{ id: activeId, agent: 'antigravity', label: activeId, email: null, plan: null, signedIn, createdAt: 0 }],
  active: { antigravity: activeId },
  autoSwitch: false
})

describe('agentCatalogScope', () => {
  it('changes the native catalog scope when active account, sign-in state, or CLI version/path changes', () => {
    const initial = agentCatalogScope('antigravity', accounts('default', false), environment())
    const signedIn = agentCatalogScope('antigravity', accounts('default', true), environment())
    const switchedAccount = agentCatalogScope('antigravity', accounts('own', true), environment())
    const upgradedCli = agentCatalogScope('antigravity', accounts('own', true), environment({ version: '1.6.0' }))
    const movedCli = agentCatalogScope('antigravity', accounts('own', true), environment({ path: '/usr/local/bin/agy' }))

    expect(new Set([initial, signedIn, switchedAccount, upgradedCli, movedCli]).size).toBe(5)
  })

  it('uses environment check signedIn for default account when account list has not loaded', () => {
    const before = agentCatalogScope('antigravity', null, environment({ signedIn: false }))
    const after = agentCatalogScope('antigravity', null, environment({ signedIn: true }))
    expect(before).not.toBe(after)
  })
})
