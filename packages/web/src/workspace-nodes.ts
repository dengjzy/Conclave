import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ModelProvider, Node, RpcResult, WorkbenchSpaceV2 } from '@conclave/protocol'
import { saveWorkbench, useActiveSpace, useCore } from './core-store'
import { t } from './i18n'

export function nodeTransportText(node: Node) {
  const transport = node.transport
  switch (transport.kind) {
    case 'ssh':
      return ['SSH', `${transport.user ? transport.user + '@' : ''}${transport.host}${transport.port && transport.port !== 22 ? ':' + transport.port : ''}`].join(' · ')
    case 'http': {
      const url = new URL(transport.url)
      return 'HTTP · ' + url.host + (url.pathname === '/' ? '' : url.pathname)
    }
    case 'core': {
      const url = new URL(transport.url)
      return t('Nodes.coreTransport') + ' · ' + url.host + (url.pathname === '/' ? '' : url.pathname)
    }
    case 'custom_command':
      return t('Nodes.transportCmd') + ' · ' + transport.command
    case 'local':
      return t('Nodes.transportLocal')
  }
}

export function spaceNodes(nodes: readonly Node[], spaceId: string): Node[] {
  return nodes.filter(node => node.allowedSpaces === null || node.allowedSpaces.includes(spaceId))
}

export async function saveDefaultNode(space: WorkbenchSpaceV2, nodeId: string) {
  return saveWorkbench(space.id, { defaultNodeId: nodeId })
}

export function localNodeLabel() {
  return t('Nodes.transportLocal')
}

export function useFederationSupported() {
  return useCore(s => s.rpc?.features.includes('core-node-federation') ?? false)
}

export function useCoreNodes(online = true) {
  const nodes = useCore(s => s.nodes)
  const supported = useFederationSupported()
  return useMemo(() => supported
    ? nodes.filter(node => node.transport.kind === 'core' && (!online || node.status === 'online'))
    : [], [nodes, online, supported])
}

export function useNodeLabel(nodeId?: string) {
  const label = useCore(s => s.nodes.find(node => node.id === nodeId)?.label)
  return nodeId && nodeId !== 'local' ? label ?? nodeId : localNodeLabel()
}

export function useNodeProviders(nodeId?: string) {
  const rpc = useCore(s => s.rpc)
  const local = useCore(s => s.modelProviders)
  const { space } = useActiveSpace()
  const [scoped, setScoped] = useState<{ nodeId: string; spaceId: string; providers: ModelProvider[] }>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(current => current + 1), [])
  const ready = useCore(s => s.nodes.some(node => node.id === nodeId && node.status === 'online'))
  useEffect(() => {
    if (!rpc || !nodeId || nodeId === 'local' || !ready) return
    let live = true
    void rpc.call('modelProviders.list', { nodeId, spaceId: space.id }).then(providers => {
      if (live) setScoped({ nodeId, spaceId: space.id, providers })
    }).catch(() => {})
    return () => { live = false }
  }, [rpc, nodeId, ready, space.id, revision])
  const providers = !nodeId || nodeId === 'local' ? local
    : scoped && scoped.nodeId === nodeId && scoped.spaceId === space.id ? scoped.providers : emptyProviders
  return { providers, refresh }
}

const emptyProviders: ModelProvider[] = []

export function useNodeInspection(nodeId?: string, includeLocal = false) {
  const rpc = useCore(s => s.rpc)
  const status = useCore(s => s.nodes.find(node => node.id === nodeId)?.status)
  const [result, setResult] = useState<RpcResult<'nodes.inspect'>>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(current => current + 1), [])
  useEffect(() => {
    if (!rpc?.features.includes('node-connection-test') || !nodeId || (nodeId === 'local' && !includeLocal)) return
    let live = true
    void rpc.call('nodes.inspect', { id: nodeId }).then(inspected => {
      if (live) setResult(inspected)
    }).catch(() => {})
    return () => { live = false }
  }, [rpc, nodeId, status, revision, includeLocal])
  return { inspection: result?.id === nodeId ? result : undefined, refresh }
}
