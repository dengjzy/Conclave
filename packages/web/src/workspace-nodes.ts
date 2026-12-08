import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentUsage, ModelProvider, Node, NodeInspection, RpcConnection, RpcResult, WorkbenchSpaceV2 } from '@conclave/protocol'
import { loadNodeUsage, refreshUsage, saveWorkbench, useActiveSpace, useCore } from './core-store'
import { t } from './i18n'

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function isLoopbackUrl(value: string): boolean {
  return URL.canParse(value) && loopbackHosts.has(new URL(value).hostname)
}

export function nodeConnectionInfo(node: Node, inspection?: NodeInspection) {
  const { transport } = node
  if (transport.kind !== 'core') return undefined
  const activeUrl = node.activeUrl ?? inspection?.core?.activeUrl ?? transport.url
  const url = new URL(activeUrl)
  const loopback = loopbackHosts.has(url.hostname)
  const target = transport.sshTarget
  const sshLabel = target?.host ? `${target.user ? target.user + '@' : ''}${target.host}${target.port ? ':' + target.port : ''}` : undefined
  const method = loopback ? (sshLabel ? 'Nodes.connectionSshTunnel' : 'Nodes.connectionLocalTunnel') : 'Nodes.connectionDirect'
  const address = url.host + (url.pathname === '/' ? '' : url.pathname)
  const sshRoute = sshLabel ? (loopback ? ` → ${sshLabel}` : ` · ${t('Nodes.connectionSshHost', { host: sshLabel })}`) : ''
  return {
    text: `${t(method)} · ${address}${sshRoute}`,
    activeUrl,
    sshLabel,
    onFallback: url.href !== new URL(transport.url).href,
    fallbackCount: transport.fallbackUrls?.length ?? 0,
    manageTunnel: target?.manageTunnel ?? false,
    tunnelState: node.tunnelState ?? inspection?.tunnelState,
    tunnelError: node.tunnelError ?? inspection?.tunnelError
  }
}

export function nodeTransportText(node: Node, inspection?: NodeInspection): string {
  const transport = node.transport
  switch (transport.kind) {
    case 'ssh':
      return ['SSH', `${transport.user ? transport.user + '@' : ''}${transport.host}${transport.port && transport.port !== 22 ? ':' + transport.port : ''}`].join(' · ')
    case 'http': {
      const url = new URL(transport.url)
      return 'HTTP · ' + url.host + (url.pathname === '/' ? '' : url.pathname)
    }
    case 'core':
      return nodeConnectionInfo(node, inspection)?.text ?? t('Nodes.coreTransport')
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

const emptyAccountUsage: AgentUsage[] = []

export function useNodeUsage(nodeId = 'local') {
  const { space } = useActiveSpace()
  const rpc = useCore(s => s.rpc)
  const remote = useCore(s => nodeId !== 'local' && s.nodes.some(node =>
    node.id === nodeId && node.transport.kind === 'core' && node.status === 'online' &&
    (node.allowedSpaces === null || node.allowedSpaces.includes(space.id))
  ))
  const usage = useCore(s => nodeId === 'local' ? s.usage : remote ? s.remoteUsageByNode[nodeId] ?? null : null)
  const accountUsage = useCore(s => nodeId === 'local' ? s.accountUsage : remote ? s.remoteAccountUsageByNode[nodeId] ?? emptyAccountUsage : emptyAccountUsage)
  const refreshRemote = useCallback(async () => {
    if (remote) await loadNodeUsage(nodeId, space.id, true)
  }, [nodeId, remote, space.id])
  useEffect(() => {
    if (!rpc || !remote) return
    const load = () => { void loadNodeUsage(nodeId, space.id) }
    load()
    const interval = setInterval(load, 60_000)
    return () => clearInterval(interval)
  }, [rpc, nodeId, remote, space.id])
  return { usage, accountUsage, nodeId, refresh: nodeId === 'local' ? refreshUsage : refreshRemote }
}

type NodeInspectionRequest = { status: Node['status'] | undefined; promise: Promise<RpcResult<'nodes.inspect'>> }
type NodeInspectionCache = {
  results: Map<string, RpcResult<'nodes.inspect'>>
  requests: Map<string, NodeInspectionRequest>
}

const inspectionCaches = new WeakMap<RpcConnection, NodeInspectionCache>()

function inspectNode(rpc: RpcConnection, nodeId: string, status: Node['status'] | undefined) {
  let cache = inspectionCaches.get(rpc)
  if (!cache) {
    cache = { results: new Map(), requests: new Map() }
    inspectionCaches.set(rpc, cache)
  }
  const { results, requests } = cache
  const pending = requests.get(nodeId)
  if (pending && pending.status === status) return pending.promise
  const request = rpc.call('nodes.inspect', { id: nodeId }).then(inspection => {
    if (requests.get(nodeId)?.promise === request) results.set(nodeId, inspection)
    return inspection
  }).finally(() => {
    if (requests.get(nodeId)?.promise === request) requests.delete(nodeId)
  })
  requests.set(nodeId, { status, promise: request })
  return request
}

export function useNodeInspection(nodeId?: string, includeLocal = false) {
  const rpc = useCore(s => s.rpc)
  const status = useCore(s => s.nodes.find(node => node.id === nodeId)?.status)
  const [, setResult] = useState<RpcResult<'nodes.inspect'>>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(current => current + 1), [])
  useEffect(() => {
    if (!rpc?.features.includes('node-connection-test') || !nodeId || (nodeId === 'local' && !includeLocal)) return
    let live = true
    void inspectNode(rpc, nodeId, status).then(inspected => {
      if (live) setResult(inspected)
    }).catch(() => {})
    return () => { live = false }
  }, [rpc, nodeId, status, revision, includeLocal])
  const inspection = rpc && nodeId && (nodeId !== 'local' || includeLocal) ? inspectionCaches.get(rpc)?.results.get(nodeId) : undefined
  return { inspection, refresh }
}
