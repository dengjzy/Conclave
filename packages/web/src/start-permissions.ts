import { agentDescriptor, type AgentKind, type ChatModel, ChatPermissionMode } from '@conclave/protocol'
import { usePreferences } from './preferences'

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
export function startModes(agent: AgentKind, model: ChatModel | undefined): ChatPermissionMode[] {
  const { startModes, capabilities } = agentDescriptor(agent)
  return [...startModes, ...(model?.autoMode && capabilities.autoMode ? ['auto' as const] : []), ...(capabilities.bypass ? ['bypass' as const] : [])]
}
