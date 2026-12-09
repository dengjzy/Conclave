import { RESERVED_MCP_SERVER_NAME } from '@conclave/protocol'
import type { AgentCommand, AgentMcpServer } from '../../agent-command'
import type { AgentLaunch } from '../agent-adapter'

const tomlTable = (values: Record<string, string>) => `{${Object.entries(values).map(([key, value]) => `${JSON.stringify(key)}=${JSON.stringify(value)}`).join(',')}}`

// A whole entry, as an inline table: it replaces one of the same name in the user's config.toml
// rather than merging with it. JSON arrays of strings are TOML arrays too.
function codexServer(server: AgentMcpServer): string {
  return server.type === 'stdio'
    ? `{command=${JSON.stringify(server.command)},args=${JSON.stringify(server.args)}${server.env ? `,env=${tomlTable(server.env)}` : ''}}`
    : `{url=${JSON.stringify(server.url)}}`
}

// Sandbox roots travel with each turn. MCP servers and instructions use TOML config overrides.
export function codexCommand({ mcp, userMcp = [], instructions, account }: AgentLaunch): AgentCommand {
  const env = account?.env
  return { command: 'codex', ...(env ? { env } : {}), args: [
    'app-server',
    ...(mcp ? ['-c', `mcp_servers.${RESERVED_MCP_SERVER_NAME}.command=${JSON.stringify(mcp.command)}`, '-c', `mcp_servers.${RESERVED_MCP_SERVER_NAME}.args=${JSON.stringify(mcp.args)}`, ...(mcp.env ? ['-c', `mcp_servers.${RESERVED_MCP_SERVER_NAME}.env=${tomlTable(mcp.env)}`] : [])] : []),
    ...userMcp.flatMap((server) => ['-c', `mcp_servers.${server.name}=${codexServer(server)}`]),
    ...(instructions ? ['-c', `developer_instructions=${JSON.stringify(instructions)}`] : [])
  ] }
}
