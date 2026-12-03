import type { DatabaseSync } from 'node:sqlite'
import { WorkspaceTabState, RoomMessage, type Conversation, type RpcParsedParams } from '@conclave/protocol'
import { Rejection } from './rejection'

export const WORKSPACE_PANES_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_panes (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE, tab_id TEXT NOT NULL,
  revision INTEGER NOT NULL, state_json TEXT NOT NULL, PRIMARY KEY(space_id,tab_id)
);
CREATE TABLE IF NOT EXISTS workspace_room_messages (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE, tab_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY, matter_id TEXT REFERENCES matters(id) ON DELETE SET NULL, data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workspace_room_stream ON workspace_room_messages(space_id,tab_id);
`

type Scope = RpcParsedParams<'workspace.paneState'>
export function readPanes(db: DatabaseSync, { spaceId, tabId, initial }: Scope) {
  if (initial) db.prepare('INSERT OR IGNORE INTO workspace_panes(space_id,tab_id,revision,state_json) VALUES(?,?,1,?)').run(spaceId, tabId, JSON.stringify(initial))
  const row = db.prepare('SELECT revision,state_json FROM workspace_panes WHERE space_id=? AND tab_id=?').get(spaceId, tabId)
  return row ? { revision: Number(row.revision), state: WorkspaceTabState.parse(JSON.parse(String(row.state_json))) } : null
}

export function savePanes(db: DatabaseSync, { spaceId, tabId, state, revision }: RpcParsedParams<'workspace.savePanes'>) {
  const json = JSON.stringify(state)
  const result = revision === 0
    ? db.prepare('INSERT OR IGNORE INTO workspace_panes(space_id,tab_id,revision,state_json) VALUES(?,?,1,?)').run(spaceId, tabId, json)
    : db.prepare('UPDATE workspace_panes SET revision=revision+1,state_json=? WHERE space_id=? AND tab_id=? AND revision=?').run(json, spaceId, tabId, revision)
  if (!result.changes) throw new Rejection('workspace-layout-conflict')
  return { state, revision: revision + 1 }
}

export function roomMessages(db: DatabaseSync, { spaceId, tabId }: Scope) {
  return db.prepare('SELECT data_json FROM workspace_room_messages WHERE space_id=? AND tab_id=? ORDER BY rowid DESC LIMIT 100').all(spaceId, tabId)
    .reverse().map(row => RoomMessage.parse(JSON.parse(String(row.data_json))))
}

export class RoomSummons {
  private deliveries = new Map<string, Promise<RoomMessage>>()

  async send(db: DatabaseSync, input: RpcParsedParams<'workspace.summon'>, chat: Conversation, deliver: () => Promise<void>) {
    const { id, spaceId, tabId, conversationId, text } = input
    if ((chat.spaceId ?? 'default') !== spaceId || chat.id !== conversationId || chat.workflowManaged || chat.parentConversationId || chat.helperOf) throw new Rejection('workspace-peer-unavailable')
    const proposed: RoomMessage = { id, conversationId, text, agent: chat.agent, nodeId: chat.nodeId ?? 'local', sentAt: Date.now(), status: 'deferred' }
    db.prepare('INSERT OR IGNORE INTO workspace_room_messages(space_id,tab_id,id,matter_id,data_json) VALUES(?,?,?,?,?)').run(spaceId, tabId, id, input.matterId ?? null, JSON.stringify(proposed))
    const row = db.prepare('SELECT data_json FROM workspace_room_messages WHERE space_id=? AND tab_id=? AND id=?').get(spaceId, tabId, id)
    if (!row) throw new Rejection('workspace-message-conflict')
    const current = RoomMessage.parse(JSON.parse(String(row.data_json)))
    if (current.text !== text || current.conversationId !== conversationId) throw new Rejection('workspace-message-conflict')
    if (current.status === 'sent' || chat.nodeOffline || chat.archivedAt || chat.workspaceReadOnly || chat.chatOptions?.permissionMode === 'readOnly') return current
    const pending = this.deliveries.get(id)
    if (pending) return pending
    const work = deliver().then(() => {
      const sent = { ...current, status: 'sent' as const }
      db.prepare('UPDATE workspace_room_messages SET data_json=? WHERE id=?').run(JSON.stringify(sent), id)
      return sent
    }).catch((error: unknown) => {
      if (error instanceof Rejection && ['node-offline', 'node-credential-unavailable', 'node-incompatible'].includes(error.reason)) return current
      throw error
    }).finally(() => this.deliveries.delete(id))
    this.deliveries.set(id, work)
    return work
  }
}

export async function roomStream(db: DatabaseSync, scope: Scope, replies: (id: string) => Promise<readonly { eventKey: string; text: string; complete: boolean }[]>) {
  const messages = roomMessages(db, scope)
  const waiting = messages.filter(row => row.status === 'sent' && !row.reply)
  await Promise.all([...new Set(waiting.map(row => row.conversationId))].map(async id => {
    const transcript = await replies(id)
    const byKey = new Map(transcript.filter(item => item.complete).map(item => [item.eventKey, item.text]))
    for (const row of waiting.filter(row => row.conversationId === id)) {
      const reply = byKey.get(`chat:${row.id}:assistant`)
      if (!reply) continue
      row.reply = reply.slice(0, 16000)
      db.prepare('UPDATE workspace_room_messages SET data_json=? WHERE id=?').run(JSON.stringify(row), row.id)
    }
  }))
  return messages
}
