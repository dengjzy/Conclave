import { spaceIdOf, type Conversation } from '@conclave/protocol'

export function filterConversationsForSpace(
  conversations: Readonly<Record<string, Conversation>>,
  spaceId: string
): Record<string, Conversation> {
  const result: Record<string, Conversation> = {}
  for (const [id, conversation] of Object.entries(conversations)) {
    if (spaceIdOf(conversation) === spaceId) {
      result[id] = conversation
    }
  }
  return result
}
