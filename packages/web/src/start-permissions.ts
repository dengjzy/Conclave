import { agentDescriptor, type AgentDescriptor, type AgentKind, type ChatModel, ChatPermissionMode, type RpcConnection } from '@conclave/protocol'
import { usePreferences } from './preferences'
import { useCore } from './core-store'
import { readNodeInspection, useNodeInspection } from './workspace-nodes'

export type LegacyPermissionModes = AgentDescriptor['legacyPermissionModes']
const CLIENT_BYPASS = 'antigravity-client-bypass'

// A paired Core must advertise the new meaning at both ends of the route.
export function legacyPermissionModes(agent: AgentKind | null, rpc: RpcConnection | null, nodeId?: string, peerFeatures?: readonly string[]): LegacyPermissionModes {
  if (!agent || (rpc?.features.includes(CLIENT_BYPASS) && (!nodeId || nodeId === 'local' || peerFeatures?.includes(CLIENT_BYPASS)))) return undefined
  return agentDescriptor(agent).legacyPermissionModes
}

export function useLegacyPermissionModes(agent: AgentKind | null, nodeId?: string): LegacyPermissionModes {
  const rpc = useCore(s => s.rpc)
  const { inspection } = useNodeInspection(agent && agentDescriptor(agent).legacyPermissionModes && rpc?.features.includes(CLIENT_BYPASS) ? nodeId : undefined)
  return legacyPermissionModes(agent, rpc, nodeId, inspection?.core?.features)
}

// A sidebar action can reuse a Line before any composer has inspected its node.
export async function readLegacyPermissionModes(agent: AgentKind, rpc: RpcConnection, nodeId?: string): Promise<LegacyPermissionModes> {
  if (!agentDescriptor(agent).legacyPermissionModes || !nodeId || nodeId === 'local' || !rpc.features.includes(CLIENT_BYPASS)) return legacyPermissionModes(agent, rpc, nodeId)
  const peer = await readNodeInspection(rpc, nodeId).catch(() => null)
  return legacyPermissionModes(agent, rpc, nodeId, peer?.core?.features)
}

export function displayedPermissionMode(mode: string, legacy: LegacyPermissionModes): string
export function displayedPermissionMode(mode: string | null | undefined, legacy: LegacyPermissionModes): string | null
export function displayedPermissionMode(mode: string | null | undefined, legacy: LegacyPermissionModes): string | null {
  const parsed = ChatPermissionMode.safeParse(mode)
  return (parsed.success ? legacy?.[parsed.data] : undefined) ?? mode ?? null
}

export function wirePermissionMode(mode: ChatPermissionMode, legacy: LegacyPermissionModes) {
  const alias = legacy?.[mode] ? mode : legacy && ChatPermissionMode.options.find(key => legacy[key] === mode)
  return alias ? { permissionMode: alias, clientBypass: false } : { permissionMode: mode }
}

export function resolveStartMode(agent: AgentKind, offered: readonly string[], globalMode: string, custom?: string): ChatPermissionMode {
  const { defaultStartMode: preferred, startModes } = agentDescriptor(agent)
  for (const mode of [custom, globalMode]) {
    if (!mode || !offered.includes(mode)) continue
    const parsed = ChatPermissionMode.safeParse(mode)
    if (parsed.success) return parsed.data
  }
  return offered.includes(preferred) ? preferred : startModes[0]!
}

export function defaultStartMode(agent: AgentKind, offered: readonly string[]): ChatPermissionMode {
  const { globalDefaultPermission, agentDefaultPermissions } = usePreferences.getState()
  return resolveStartMode(agent, offered, globalDefaultPermission, agentDefaultPermissions[agent])
}

// What a new conversation can start in, with auto where the model takes it (as the agent's catalog
// says) and bypass where the agent has it, in the order a running chat lists them.
export function startModes(agent: AgentKind, model: ChatModel | undefined, legacy?: LegacyPermissionModes): ChatPermissionMode[] {
  const { startModes, capabilities } = agentDescriptor(agent)
  const modes = [...startModes]
  if (model?.autoMode && capabilities.autoMode) modes.push('auto')
  if (capabilities.bypass) modes.push('bypass')
  return [...new Set(modes.map(mode => legacy?.[mode] ?? mode))]
}
