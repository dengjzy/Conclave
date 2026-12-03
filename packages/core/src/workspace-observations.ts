import { isHelper, spaceIdOf, type Conversation, type Environment, type Node, type RpcResult, type Terminal } from '@conclave/protocol'
import { isCoreNode, type CoreNodeFederation } from './core-node-federation'
import type { ConversationService } from './conversation-service'
import type { SessionHost } from './daemon-client'
import type { EnvironmentService } from './environment-check'
import { commitsSince } from './git-changes'
import type { WorkflowCatalog } from './workflow-catalog'

type Activity = RpcResult<'workspace.activity'>
type Delivery = RpcResult<'workspace.delivery'>

function harnesses(environment: Environment | null) {
  return (environment?.checks ?? []).flatMap(check => check.tool !== 'git' && check.status === 'ok' ? [check.tool] : [])
}

function latestLiveConversations(conversations: Conversation[], sessionIds?: ReadonlySet<string>) {
  return conversations.filter(chat => !chat.nodeOffline && chat.sessionId !== null && (!sessionIds || sessionIds.has(chat.sessionId)))
}

function latestLiveTerminals(terminals: Terminal[], sessionIds?: ReadonlySet<string>) {
  return terminals.filter(terminal => !terminal.nodeOffline && !terminal.exited && (!sessionIds || sessionIds.has(terminal.sessionId)))
}

function matterByConversation(catalog: WorkflowCatalog, spaceId: string) {
  const rows = catalog.db.prepare(`SELECT step.conversation_id AS conversationId, run.matter_id AS matterId
    FROM step_runs AS step JOIN work_runs AS run ON run.id = step.run_id
    WHERE run.space_id = ? AND step.conversation_id IS NOT NULL AND run.matter_id IS NOT NULL`).all(spaceId)
  return new Map(rows.map(row => [String(row.conversationId), String(row.matterId)]))
}

export async function workspaceActivity(
  catalog: WorkflowCatalog,
  spaceId: string,
  countsOnly: boolean,
  sessions: SessionHost,
  environment: EnvironmentService,
  localConversations: Conversation[],
  localTerminals: Terminal[],
  nodes: Node[],
  federation?: CoreNodeFederation
): Promise<Activity> {
  catalog.requireSpace(spaceId)
  const daemon = await sessions.request('list', {}).catch(() => null)
  const live = new Set(daemon?.sessions.flatMap(session => session.exited ? [] : [session.sessionId]))
  const localChats = latestLiveConversations(localConversations, live)
  const localShells = latestLiveTerminals(localTerminals, live)
  const localCount = daemon ? new Set([...localChats, ...localShells].map(entry => entry.sessionId)).size : null
  if (countsOnly) return { runningCount: localCount, pendingOutputs: 0, nodes: [], conversations: [], terminals: [] }

  const remoteChats = latestLiveConversations(federation?.conversations({}) ?? [])
  const remoteShells = latestLiveTerminals(federation?.terminals({}) ?? [])
  const peers = federation ? nodes.filter(isCoreNode).filter(node => node.hasCredential && (node.status === 'online' || node.status === 'degraded')) : []
  const peerCounts = await Promise.all(peers.map(async node => {
    const peer = await federation?.workspaceCount(node).catch(() => null)
    return peer ?? new Set([...remoteChats, ...remoteShells]
      .filter(entry => entry.nodeId === node.id).map(entry => entry.sessionId)).size
  }))
  const runningCount = localCount === null ? null : peerCounts.reduce((sum, count) => sum + count, localCount)

  const machines = await Promise.all(nodes.filter(node => node.allowedSpaces === null || node.allowedSpaces.includes(spaceId)).map(async node => {
    if (node.transport.kind === 'local') {
      return { node: { ...node, status: daemon ? 'online' as const : 'offline' as const }, agents: harnesses(await environment.check().catch(() => null)) }
    }
    const found = federation && isCoreNode(node) && node.status === 'online' && node.hasCredential
      ? await federation.onNode(node, 'system.environment', {}).catch(() => null) : null
    return { node, agents: harnesses(found) }
  }))
  const matterIds = matterByConversation(catalog, spaceId)
  const conversations = [...localChats, ...remoteChats].filter(chat => spaceIdOf(chat) === spaceId && !isHelper(chat) && !chat.archivedAt)
    .map(({ id, title, agent, nodeId, workflowManaged, updatedAt }) => ({
      id, title, agent, nodeId, workflowManaged, updatedAt, matterId: matterIds.get(id) ?? null
    })).sort((a, b) => b.updatedAt - a.updatedAt)
  const terminals = [...localShells, ...remoteShells].filter(shell => spaceIdOf(shell) === spaceId)
    .sort((a, b) => b.createdAt - a.createdAt)
  const pendingOutputs = Number(catalog.db.prepare('SELECT COUNT(*) AS count FROM artifacts WHERE space_id = ?').get(spaceId)?.count ?? 0)
  return { runningCount, pendingOutputs, nodes: machines, conversations, terminals }
}

export async function workspaceDelivery(
  catalog: WorkflowCatalog,
  conversations: ConversationService,
  spaceId: string,
  federation?: CoreNodeFederation
): Promise<Delivery> {
  catalog.requireSpace(spaceId)
  const artifacts = catalog.artifacts({ spaceId }).reverse()
  const matterIds = matterByConversation(catalog, spaceId)
  const sources: (() => Promise<Delivery['commits']>)[] = [
    ...conversations.listAll().filter(chat => spaceIdOf(chat) === spaceId), ...(federation?.conversations({ spaceId }) ?? [])
  ]
    .filter(chat => chat.projectPaths.length > 0 && !chat.nodeOffline && !isHelper(chat))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(chat => async () => {
      const route = federation?.routes.get('conversation', chat.id)
      const history = federation && route
        ? (await federation.onRoute(route, 'conversations.changes', { id: route.remoteId }).catch(() => []))
          .map(folder => ({ project: folder.path, commits: folder.commits ?? [] }))
        : await conversations.commitHistory(chat.id).catch(() => [])
      return history.flatMap(({ project, commits }) => commits.map(commit => ({
        ...commit, project, conversationId: chat.id, matterId: matterIds.get(chat.id) ?? null
      })))
    })
  for (const run of catalog.runs({ spaceId })) {
    for (const worktree of catalog.worktrees(run.id)) {
      sources.push(async () => (await commitsSince(worktree.worktreePath, worktree.baseCommit).catch(() => []))
        .map(commit => ({ ...commit, project: worktree.worktreePath, matterId: run.matterId, conversationId: null })))
    }
  }
  const commits: Delivery['commits'] = []
  for (let offset = 0; offset < sources.length; offset += 8) {
    commits.push(...(await Promise.all(sources.slice(offset, offset + 8).map(read => read()))).flat())
  }
  const seen = new Set<string>()
  return { artifacts, commits: commits.filter(({ project, sha }) => {
    const identity = `${project}/${sha}`
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  }) }
}
