import type { WorkflowMcpBinding } from '@conclave/protocol'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentMcpServer } from './agent-command'
import { mcpCommand } from './mcp-command'
import { WorkflowCatalog } from './workflow-catalog'
import { Rejection } from './rejection'

export function resourceMcpServers(
  db: DatabaseSync,
  home: string,
  spaceId: string,
  resourceIds: readonly string[],
  readOnly: boolean,
  binding: WorkflowMcpBinding
): AgentMcpServer[] {
  const catalog = new WorkflowCatalog(db)
  return [...new Set(resourceIds)].flatMap((id) => {
    const resource = catalog.resource(id)
    if (resource.spaceId !== null && resource.spaceId !== spaceId) throw new Rejection('resource-space-mismatch')
    const connector = resource.connector
    if (!connector?.mcpStdio && !connector?.mcpHttpUrl && !connector?.mcpServerName) return []
    return [
      {
        type: 'stdio' as const,
        name: 'resource_' + id.replaceAll('-', ''),
        ...mcpCommand(
          '--home',
          home,
          '--resource',
          id,
          '--workflow-step',
          JSON.stringify(binding),
          ...(readOnly ? ['--read-only'] : [])
        )
      }
    ]
  })
}
