import { describe, expect, it } from 'vitest'
import type { AgentAccounts, Environment } from '@conclave/protocol'
import { agentCatalogScope } from './agent-models'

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
