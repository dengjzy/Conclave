import { describe, expect, it } from 'vitest'
import { agentReadiness, agentSetupIdentity } from './agent-readiness'
import { EnvironmentCheck, environmentProblems, type Environment } from './environment'
import type { AgentKind } from './agent'

const check = (agent: AgentKind, fields: Partial<EnvironmentCheck> = {}): Environment => ({ checks: [{ tool: agent, status: 'ok', version: '1.0.0', path: `/bin/${agent}`, signedIn: false, ...fields }], checkedAt: 0, searchPath: [] })

describe('agentReadiness', () => {
  it('waits for facts and does not offer installation for an agent an older core never reports', () => {
    expect(agentReadiness('claude', null, [])).toEqual({ state: 'checking' })
    expect(agentReadiness('codex', check('claude'), [])).toEqual({ state: 'unsupported' })
  })

  it('distinguishes disabled, missing CLI, and a missing managed runtime', () => {
    expect(agentReadiness('claude', check('claude', { signedIn: true }), ['claude'])).toEqual({ state: 'disabled' })
    expect(agentReadiness('claude', check('claude', { status: 'missing' }), [])).toEqual({ state: 'missing' })
    const env = check('cursor', { status: 'missing' })
    env.detectedAgents = [{ id: 'cursor', name: 'Cursor', locations: [{ source: 'application', path: '/Cursor.app' }] }]
    expect(agentReadiness('cursor', env, [])).toEqual({ state: 'cli-missing' })
    expect(agentReadiness('antigravity', { ...check('antigravity', { status: 'missing' }), detectedAgents: [{ id: 'antigravity', name: 'Antigravity', locations: [{ source: 'application', path: '/Antigravity.app' }] }] }, [])).toEqual({ state: 'missing' })
  })

  it('does not let credentials bypass failed probes or incompatible releases', () => {
    for (const problem of ['probe-failed', 'incompatible-version'] as const) {
      expect(agentReadiness('claude', check('claude', { status: 'unknown', signedIn: true, problem }), [])).toEqual({ state: problem })
    }
    expect(agentReadiness('claude', check('claude', { status: 'unknown', version: '0.1.0' }), [])).toEqual({ state: 'needs-check' })
  })

  it('accepts native sign-in without treating a working CLI as signed in', () => {
    expect(agentReadiness('claude', check('claude', { signedIn: true }), [])).toEqual({ state: 'ready', via: 'account' })
    expect(agentReadiness('claude', check('claude'), []).state).toBe('needs-account')
  })

  it('gives disabled settings precedence over native sign-in across agents', () => {
    expect(agentReadiness('codex', check('codex', { signedIn: true }), ['codex']).state).toBe('disabled')
    expect(agentReadiness('codex', check('codex', { signedIn: true }), ['claude']).state).toBe('ready')
  })

  it('keeps unknown native configuration separate from proven sign-out and first-use authorization', () => {
    expect(agentReadiness('claude', check('claude', { signedIn: null }), [])).toEqual({ state: 'unknown-auth' })
    expect(agentReadiness('opencode', check('opencode', { signedIn: null }), [])).toEqual({ state: 'unknown-auth' })
    expect(agentReadiness('opencode', check('opencode'), [])).toEqual({ state: 'needs-provider' })
    expect(agentReadiness('antigravity', check('antigravity'), [])).toEqual({ state: 'authorize-on-use' })
  })

  it('keeps native account readiness independent of Git errors', () => {
    const environment = check('claude', { signedIn: true })
    expect(environmentProblems(environment, { disabled: [] })).toEqual([])
    expect(environmentProblems(check('claude'), { disabled: [] })).toEqual([{ code: 'no-signed-in-agent' }])
    expect(environmentProblems({ checks: [{ tool: 'git', status: 'missing', path: null, version: null, signedIn: null }, ...environment.checks] }, { disabled: [] })).toEqual([{ code: 'git-missing' }])
  })

  it('reads the new reason optionally and scopes user confirmation to a working installation', () => {
    expect(EnvironmentCheck.parse(check('claude').checks[0]).problem).toBeUndefined()
    expect(agentSetupIdentity('claude', check('claude'))).not.toBe(agentSetupIdentity('claude', check('claude', { version: '2.0.0' })))
    expect(agentSetupIdentity('claude', check('claude', { status: 'unknown' }))).toBeNull()
  })
})
