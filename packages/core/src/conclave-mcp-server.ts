import type { PeerBinding, McpServer as UserMcpServer } from '@conclave/protocol'
import type { AgentMcpServer, McpServer } from './agent-command'
import { mcpCommand } from './mcp-command'

// The conversation's Conclave tools, including saved workbench views in its own space.
export function conclaveChatMcpServer(home: string, conversationId: string, { history = false, peer }: { history?: boolean; peer?: PeerBinding | null } = {}): McpServer {
  return mcpCommand('--home', home, '--conversation', conversationId, ...(history ? ['--history'] : []), ...(peer ? ['--peer', JSON.stringify(peer)] : []))
}

// One of the user's MCP servers as an agent is handed it. Conclave's launcher (mcp-main --run) starts a
// command with its env, and carries a server's messages where it needs headers; a server that
// needs nothing is reached at its address by the agent itself. readOnly: always through the
// launcher, which hands on only the server's read-only tools.
export function userMcpServer(home: string, server: UserMcpServer, readOnly = false): AgentMcpServer {
  const { transport } = server
  if (!readOnly && transport.type === 'http' && transport.headerKeys.length === 0) return { name: server.name, type: 'http', url: transport.url }
  return { name: server.name, type: 'stdio', ...mcpCommand('--home', home, '--run', server.name, ...(readOnly ? ['--read-only'] : [])) }
}
