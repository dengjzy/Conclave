import type { AgentKind } from './agent'
import { agentDescriptor } from './agents'
import type { Environment } from './environment'


export type AgentReadiness =
  | { state: 'checking' | 'unsupported' | 'disabled' | 'missing' | 'cli-missing' | 'incompatible-version' | 'probe-failed' | 'needs-check' | 'needs-account' | 'needs-provider' | 'unknown-auth' | 'authorize-on-use' }
  | { state: 'ready'; via: 'account' }

export function agentReadiness(agent: AgentKind, environment: Pick<Environment, 'checks' | 'detectedAgents'> | null, disabled: readonly AgentKind[]): AgentReadiness {
  if (!environment) return { state: 'checking' }
  const check = environment.checks.find((entry) => entry.tool === agent)
  if (!check) return { state: 'unsupported' }
  if (disabled.includes(agent)) return { state: 'disabled' }
  if (check.status === 'missing') {
    const app = environment.detectedAgents?.find((entry) => entry.id === agent)?.locations.some((location) => location.source === 'application')
    return { state: app && !agentDescriptor(agent).environment.missing ? 'cli-missing' : 'missing' }
  }
  if (check.problem) return { state: check.problem }
  if (check.status === 'unknown') return { state: 'needs-check' }
  if (check.signedIn === true) return { state: 'ready', via: 'account' }
  const setup = agentDescriptor(agent).setup
  if (setup === 'first-use') return { state: 'authorize-on-use' }
  if (check.signedIn === null) return { state: 'unknown-auth' }
  return { state: setup === 'provider' ? 'needs-provider' : 'needs-account' }
}

// A user's confirmation belongs to this installation, never a replacement or a failed probe.
export function agentSetupIdentity(agent: AgentKind, environment: Environment | null): string | null {
  const check = environment?.checks.find((entry) => entry.tool === agent)
  return check?.status === 'ok' && !check.problem ? JSON.stringify([agent, check.path, check.version]) : null
}
