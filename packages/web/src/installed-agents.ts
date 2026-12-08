import { getLocale } from './i18n'
import { useEffect, useMemo } from 'react'
import { AGENT_KINDS, type AgentKind, type Environment } from '@conclave/protocol'
import { loadCachedNodeAgents, saveCachedNodeAgents } from './agent-detection-cache'
import { useCore } from './core-store'
import { usePreferences } from './preferences'
import { useNodeInspection } from './workspace-nodes'

function foundAgents(environment: Environment): readonly AgentKind[] {
  return AGENT_KINDS.filter((kind) => environment.checks.some((check) => check.tool === kind && check.status !== 'missing'))
}

// The agents core found on its path, in Conclave's own order. Before core says, or on a core that
// does not look, every agent Conclave knows, as before. None found also offers every one: the user
// then sees what there is to install, not an empty list, and the environment notice says what is
// wrong.
export function detectedAgents(environment: Environment | null): readonly AgentKind[] {
  if (!environment) return AGENT_KINDS
  const found = foundAgents(environment)
  return found.length > 0 ? found : AGENT_KINDS
}

// The agents Conclave offers here: those found, less the ones the user turned off. Turning off every
// one is not allowed, but should it happen the found ones stand, so there is always a choice.
export function installedAgents(environment: Environment | null, disabled: readonly AgentKind[] = []): readonly AgentKind[] {
  return enabledAgents(detectedAgents(environment), disabled)
}

function enabledAgents(detected: readonly AgentKind[], disabled: readonly AgentKind[]): readonly AgentKind[] {
  const enabled = detected.filter((kind) => !disabled.includes(kind))
  return enabled.length > 0 ? enabled : detected
}

// The same, read outside a component.
export function currentInstalledAgents(): readonly AgentKind[] {
  return installedAgents(useCore.getState().environment, usePreferences.getState().disabledAgents)
}

// The agent a conversation could hand off to, or be told has room: another one that is here.
export function otherInstalledAgent(agent: AgentKind, installed: readonly AgentKind[]): AgentKind | null {
  return installed.find((kind) => kind !== agent) ?? null
}

function useLocalEnvironment(): Environment | null {
  const environment = useCore((s) => s.environment)
  useEffect(() => {
    if (environment) saveCachedNodeAgents('local', detectedAgents(environment))
  }, [environment])
  return environment
}

export function useInstalledAgents(): readonly AgentKind[] {
  const environment = useLocalEnvironment()
  const disabled = usePreferences((s) => s.disabledAgents)
  return useMemo(() => installedAgents(environment, disabled), [environment, disabled, getLocale()])
}

export function useNodeAgents(nodeId: string): { agents: readonly AgentKind[]; loading: boolean } {
  const local = nodeId === 'local'
  const localEnvironment = useLocalEnvironment()
  const disabled = usePreferences((s) => s.disabledAgents)
  const { inspection } = useNodeInspection(local ? undefined : nodeId)
  const remoteEnvironment = inspection?.core?.environment
  const found = useMemo(() => remoteEnvironment ? foundAgents(remoteEnvironment) : undefined, [remoteEnvironment])
  useEffect(() => {
    if (found) saveCachedNodeAgents(nodeId, found)
  }, [nodeId, found])

  if (local && localEnvironment) return { agents: installedAgents(localEnvironment, disabled), loading: false }
  if (found) return { agents: found.length ? found : AGENT_KINDS, loading: false }
  const cached = loadCachedNodeAgents(nodeId)
  if (!cached?.length) return { agents: [], loading: true }
  return { agents: local ? enabledAgents(cached, disabled) : cached, loading: false }
}
