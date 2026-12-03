import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Conversation, WorkspaceTabState } from '@conclave/protocol'
import { migrateCoreDatabase } from './core-database'
import { readPanes, savePanes, RoomSummons, roomStream } from './workspace-pane-store'

const state = WorkspaceTabState.parse({ mode: 'tiled', tree: { type: 'split', axis: 'horizontal', ratio: 0.55,
  first: { type: 'pane', id: 'a', kind: 'room' }, second: { type: 'pane', id: 'b', kind: 'terminal' } }, focused: 'a' })
const scope = { spaceId: 'default', tabId: 'workspace' }

it('migrates an existing space and detects concurrent edits to its pane tree', () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db, 76)
    migrateCoreDatabase(db)
    expect(readPanes(db, scope)).toBeNull()
    const first = savePanes(db, { ...scope, revision: 0, state })
    expect(first).toEqual(readPanes(db, scope))
    expect(() => savePanes(db, { ...scope, revision: 0, state })).toThrow('workspace-layout-conflict')
    const second = savePanes(db, { ...scope, revision: 1, state: { ...state, mode: 'room', focused: null } })
    expect(second.revision).toBe(2)
    expect(readPanes(db, { ...scope, spaceId: 'other' })).toBeNull()
    expect(WorkspaceTabState.safeParse({ ...state, focused: 'missing' }).success).toBe(false)
    expect(WorkspaceTabState.safeParse({ ...state, tree: { type: 'pane', id: 'a', kind: 'tools' } }).success).toBe(false)
  } finally { db.close() }
})

it('retains an offline mention across service restarts and deduplicates concurrent redelivery', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    migrateCoreDatabase(db)
    const chat = Conversation.parse({ id: randomUUID(), agent: 'claude', title: 'Ubuntu', titleLocked: false, managedWorkspace: false, workspacePath: '/tmp', projectPaths: [], createdAt: 1, updatedAt: 1,
      sessionId: null, acknowledgedAt: null, lastExit: null, nodeId: 'ubuntu-build', nodeOffline: true })
    const send = { ...scope, id: randomUUID(), conversationId: chat.id, text: 'verify' }
    let count = 0
    const deliver = async () => { count++ }
    expect((await new RoomSummons().send(db, send, chat, deliver)).status).toBe('deferred')
    expect(count).toBe(0)
    const online = { ...chat, nodeOffline: false }
    const resumed = new RoomSummons()
    const results = await Promise.all([resumed.send(db, send, online, deliver), resumed.send(db, send, online, deliver)])
    expect(count).toBe(1)
    expect(results.map(r => r.status)).toEqual(['sent', 'sent'])
    const rows = await roomStream(db, scope, async () => [{ eventKey: `chat:${send.id}:assistant`, text: 'verified', complete: true }])
    expect(rows[0]?.reply).toBe('verified')
    expect(await roomStream(db, scope, async () => [])).toEqual(rows)
    await expect(resumed.send(db, { ...send, spaceId: 'other' }, online, deliver)).rejects.toThrow('workspace-peer-unavailable')
  } finally { db.close() }
})
