import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Conversation, Terminal, rpcSchemas, type RpcResult } from '@conclave/protocol'
import { z } from 'zod'
import { Rejection } from './rejection'

const RouteRow = z.object({
  id: z.string(),
  kind: z.enum(['conversation', 'terminal']),
  nodeId: z.string(),
  remoteId: z.string(),
  spaceId: z.string(),
  state: z.string(),
  chat: z.string().nullable()
})
export type FederatedRoute = z.infer<typeof RouteRow>

const columns = 'id, kind, node_id AS nodeId, remote_id AS remoteId, space_id AS spaceId, state_json AS state, chat_json AS chat'

export class FederatedRoutes {
  constructor(private readonly db: DatabaseSync) {}

  all(kind: FederatedRoute['kind']): FederatedRoute[] {
    return this.db.prepare(`SELECT ${columns} FROM federated_routes WHERE kind=? ORDER BY rowid`).all(kind).map(row => RouteRow.parse(row))
  }

  get(kind: FederatedRoute['kind'], id: string): FederatedRoute | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM federated_routes WHERE kind=? AND id=?`).get(kind, id)
    return row ? RouteRow.parse(row) : undefined
  }

  remote(kind: FederatedRoute['kind'], nodeId: string, remoteId: string): FederatedRoute | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM federated_routes WHERE kind=? AND node_id=? AND remote_id=?`).get(kind, nodeId, remoteId)
    return row ? RouteRow.parse(row) : undefined
  }

  terminalSession(nodeId: string, sessionId: string): FederatedRoute | undefined {
    const row = this.db.prepare(`SELECT ${columns} FROM federated_routes
      WHERE kind='terminal' AND node_id=? AND json_extract(state_json, '$.sessionId')=?`).get(nodeId, sessionId)
    return row ? RouteRow.parse(row) : undefined
  }

  remember(kind: FederatedRoute['kind'], nodeId: string, spaceId: string, state: Conversation | Terminal): FederatedRoute {
    const prior = this.remote(kind, nodeId, state.id)
    if (prior && prior.spaceId !== spaceId) throw new Rejection('node-space-mismatch')
    const id = prior?.id ?? randomUUID()
    const serialized = JSON.stringify(state)
    this.db.prepare(`INSERT INTO federated_routes (id,kind,node_id,remote_id,space_id,state_json)
      VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET state_json=excluded.state_json`).run(id, kind, nodeId, state.id, spaceId, serialized)
    return { id, kind, nodeId, remoteId: state.id, spaceId, state: serialized, chat: prior?.chat ?? null }
  }

  conversation(route: FederatedRoute, nodeOffline: boolean): Conversation {
    const remote = Conversation.parse(JSON.parse(route.state))
    return {
      ...remote,
      id: route.id,
      nodeId: route.nodeId,
      remoteId: route.remoteId,
      spaceId: route.spaceId,
      nodeOffline,
      forkedFromId: remote.forkedFromId
        ? this.remote('conversation', route.nodeId, remote.forkedFromId)?.id ?? null
        : remote.forkedFromId
    }
  }

  terminal(route: FederatedRoute, nodeOffline: boolean): Terminal {
    return {
      ...Terminal.parse(JSON.parse(route.state)),
      id: route.id,
      sessionId: route.id,
      nodeId: route.nodeId,
      remoteId: route.remoteId,
      spaceId: route.spaceId,
      nodeOffline
    }
  }

  remoteSessionId(route: FederatedRoute): string {
    return Terminal.parse(JSON.parse(route.state)).sessionId
  }

  forget(route: FederatedRoute): void {
    this.db.prepare('DELETE FROM federated_routes WHERE id=?').run(route.id)
  }

  chat(route: FederatedRoute): RpcResult<'conversations.watchChat'> {
    return route.chat ? rpcSchemas['conversations.watchChat'].result.parse(JSON.parse(route.chat)) : { items: [], before: null }
  }

  saveChat(id: string, page: RpcResult<'conversations.watchChat'>): void {
    this.db.prepare('UPDATE federated_routes SET chat_json=? WHERE id=?').run(JSON.stringify(page), id)
  }
}
