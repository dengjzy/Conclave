import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { spaceIdOf, type Conversation } from '@conclave/protocol'
import { useRemoteWorkspaceSupported } from './core-store'
import { conversationFileScope } from './file-tabs'
import { useFileImageSupported, type ChatFileScope } from './file-actions'

export const ChatRoots = createContext<readonly string[]>([])
export type ChatFileNode = { nodeId: string; spaceId: string; preview: boolean }
export const ChatNode = createContext<ChatFileNode | null>(null)
const ChatFilesContext = createContext<ChatFileScope | null>(null)
export function useChatFiles(): ChatFileScope | null { return useContext(ChatFilesContext) }

export function ConversationFileProvider({ conversation, inspector = 'conversation', children }: {
  conversation: Conversation; inspector?: ChatFileScope['inspector']; children: ReactNode
}) {
  const { id, projectPaths, workspacePath, nodeId, nodeOffline } = conversation
  const spaceId = spaceIdOf(conversation)
  const roots = useMemo(() => projectPaths.length ? projectPaths : [workspacePath], [projectPaths, workspacePath])
  const remoteWorkspace = useRemoteWorkspaceSupported()
  const scope = useMemo(() => {
    const fileScope = conversationFileScope(conversation, roots, remoteWorkspace)
    return fileScope ? { ...fileScope, inspector } : null
  }, [id, nodeId, nodeOffline, spaceId, roots, remoteWorkspace, inspector])
  const preview = useFileImageSupported(nodeId)
  const node = useMemo(() => nodeId && nodeId !== 'local' ? { nodeId, spaceId, preview: preview && !nodeOffline } : null,
    [nodeId, spaceId, nodeOffline, preview])
  return <ChatNode.Provider value={node}>
    <ChatRoots.Provider value={roots}>
      <ChatFilesContext.Provider value={scope}>{children}</ChatFilesContext.Provider>
    </ChatRoots.Provider>
  </ChatNode.Provider>
}
