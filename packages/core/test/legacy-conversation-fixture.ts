// Reproduces conversation rows written by pre-v19 clients for migration and recovery tests.
import type { AgentKind, AgentProfile, TaskSource } from '@conclave/protocol'
import { ConversationStore, type LineCreation } from '../src/conversation-store'

type FormerOwner = { id: string; title: string }

export class HistoricalConversationStore extends ConversationStore {
  override create(
    agent: AgentKind,
    workspacePath: string,
    projectPaths: readonly string[],
    id?: string,
    starts?: Record<string, string>,
    task?: FormerOwner | string | null,
    routineOrLine?: FormerOwner | LineCreation | null,
    discussion?: FormerOwner | null,
    helperOf?: string | null
  ) {
    const isRoutine = routineOrLine != null && 'id' in routineOrLine
    const routine = isRoutine ? routineOrLine : null
    const chat = super.create(
      agent,
      workspacePath,
      projectPaths,
      id,
      starts,
      typeof task === 'string' ? task : helperOf,
      isRoutine ? undefined : routineOrLine ?? undefined
    )
    const taskOwner = typeof task === 'string' ? null : task
    const owner = taskOwner ?? routine ?? discussion
    if (!owner) return chat
    this.db
      .prepare(`UPDATE conversations SET title=?,title_locked=1,task_id=?,routine_id=?,discussion_id=? WHERE id=?`)
      .run(owner.title, taskOwner?.id ?? null, routine?.id ?? null, discussion?.id ?? null, chat.id)
    return this.get(chat.id)!
  }

  byTask(taskId: string) {
    return this.list().find((chat) => chat.taskId === taskId)
  }

  setSource(id: string, source: TaskSource) {
    this.db.prepare('UPDATE conversations SET source=? WHERE id=?').run(JSON.stringify(source), id)
  }

  setProfile(id: string, profile: AgentProfile, parent: string, call: string | null) {
    this.db
      .prepare('UPDATE conversations SET agent_profile=?,parent_conversation_id=?,agent_call_id=? WHERE id=?')
      .run(JSON.stringify(profile), parent, call, id)
  }

  setSquad(id: string, squadId: string, readOnly: boolean) {
    this.db
      .prepare('UPDATE conversations SET squad_run_id=?,workspace_read_only=? WHERE id=?')
      .run(squadId, Number(readOnly), id)
  }
}
