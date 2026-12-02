import { create } from 'zustand'
import type { ModelProvider, ModelProviderProbe } from '@conclave/protocol'
import { perform, useCore } from './core-store'

type Probe = { revision: number; result: ModelProviderProbe | 'running' }
export const useProviderProbes = create<{ probes: Record<string, Probe> }>()(() => ({ probes: {} }))

// Results survive navigation, but never describe a later edit of the provider.
export function providerProbeKey(id: string, nodeId?: string, spaceId?: string) {
  return nodeId ? `${spaceId}:${nodeId}:${id}` : id
}

export async function probeProvider(id: string, scoped?: { provider: ModelProvider; nodeId: string; spaceId: string }): Promise<void> {
  const provider = scoped?.provider ?? useCore.getState().modelProviders.find((entry) => entry.id === id)
  if (!provider) return
  const key = providerProbeKey(id, scoped?.nodeId, scoped?.spaceId)
  const { revision } = provider
  const current = useProviderProbes.getState().probes[key]
  if (current?.revision === revision && current.result === 'running') return
  useProviderProbes.setState(({ probes }) => ({ probes: { ...probes, [key]: { revision, result: 'running' } } }))
  const result = await perform((rpc) => rpc.call('modelProviders.probe', { id, nodeId: scoped?.nodeId, spaceId: scoped?.spaceId }))
  useProviderProbes.setState(({ probes }) => {
    if (probes[key]?.revision !== revision) return { probes }
    const { [key]: _previous, ...rest } = probes
    return { probes: result ? { ...rest, [key]: { revision, result } } : rest }
  })
}
