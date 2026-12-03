import { spaceIdOf, type Conversation } from '@conclave/protocol'
import { Rejection } from './rejection'

export function workbenchViewPermission(conversation: Conversation): 'none' | 'read' | 'write' {
  if (conversation.taskId || conversation.workflowManaged || conversation.discussionId || conversation.squadRunId ||
    conversation.routineId || conversation.parentConversationId || conversation.helperOf) return 'none'
  const mode = conversation.chatOptions?.permissionMode
  return conversation.archivedAt || conversation.workspaceReadOnly || conversation.planOnly || mode === 'plan' || mode === 'readOnly'
    ? 'read' : 'write'
}

export function requireWorkbenchViewAccess(
  { spaceId, conversationId }: { spaceId: string; conversationId?: string },
  conversationById: (id: string) => Conversation,
  write: boolean
): void {
  if (!conversationId) return
  const conversation = conversationById(conversationId)
  if (spaceIdOf(conversation) !== spaceId) throw new Rejection('saved-view-space-mismatch')
  const permission = workbenchViewPermission(conversation)
  if (permission === 'none' || (write && permission !== 'write')) throw new Rejection('saved-view-permission-denied')
}
