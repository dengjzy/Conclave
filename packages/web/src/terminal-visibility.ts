import type { AgentCliStatus, AgentKind, Terminal } from '@conclave/protocol'

type CliStatuses = Partial<Record<AgentKind, AgentCliStatus>>

type TerminalCatalog = {
  terminals: readonly Terminal[]
  agentCli: CliStatuses
  agentCliByNode: Record<string, CliStatuses>
}

export function isMaintenanceTerminal(terminal: Terminal, agentCli: CliStatuses, agentCliByNode: Record<string, CliStatuses>): boolean {
  if (terminal.maintenance === true) return true
  if ([agentCli, ...Object.values(agentCliByNode)].some(statuses => Object.values(statuses).some(status => status.terminalId === terminal.id))) return true
  // Older peers can publish a terminal before the associated status (or never report that status).
  return !terminal.conversationId && Boolean(terminal.command) && /^升级 .+ CLI$/.test(terminal.title)
}

export function userTerminals({ terminals, agentCli, agentCliByNode }: TerminalCatalog): Terminal[] {
  return terminals.filter(terminal => !isMaintenanceTerminal(terminal, agentCli, agentCliByNode))
}
