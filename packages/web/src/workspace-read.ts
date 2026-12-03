import { spaceIdOf, type RpcConnection } from '@conclave/protocol'
import { useEffect, useState } from 'react'
import { activeSpaceSnapshot, loadConversation, selectConversation, showConversationChanges, useCore } from './core-store'

const readActivity = (rpc: RpcConnection, spaceId: string) => rpc.call('workspace.activity', { spaceId })
const readDelivery = (rpc: RpcConnection, spaceId: string) => rpc.call('workspace.delivery', { spaceId })

export function useWorkspaceActivity(spaceId: string) {
  return useWorkspaceRead(readActivity, spaceId, 2_000)
}

export function useWorkspaceDelivery(spaceId: string) {
  const gitRevision = useCore(s => s.gitRevision)
  return useWorkspaceRead(readDelivery, spaceId, undefined, gitRevision)
}

export async function openWorkspaceConversation(id: string, spaceId: string, showChanges = false) {
  if (!useCore.getState().conversations[id]) await loadConversation(id)
  const conversation = useCore.getState().conversations[id]
  if (!conversation || conversation.workflowManaged || spaceIdOf(conversation) !== spaceId ||
      activeSpaceSnapshot().space.id !== spaceId) return
  selectConversation(id)
  if (showChanges) showConversationChanges()
}

function useWorkspaceRead<T>(read: (rpc: RpcConnection, spaceId: string) => Promise<T>, spaceId: string, interval?: number, gitRevision = 0) {
  const rpc = useCore(s => s.rpc)
  const revision = useCore(s => s.workflowRevision)
  const [result, setResult] = useState<{ rpc: RpcConnection; spaceId: string; value: T | null }>()
  const supported = rpc?.features.includes('workspace-activity') ?? false

  useEffect(() => {
    if (!rpc || !supported) return
    let active = true
    let pending = false
    const refresh = async () => {
      if (pending) return
      pending = true
      try {
        const value = await read(rpc, spaceId)
        if (active) setResult({ rpc, spaceId, value })
      } catch {
        if (active) setResult({ rpc, spaceId, value: null })
      } finally {
        pending = false
      }
    }
    void refresh()
    const poll = interval === undefined ? undefined : window.setInterval(() => void refresh(), interval)
    return () => {
      active = false
      if (poll !== undefined) window.clearInterval(poll)
    }
  }, [rpc, read, supported, interval, spaceId, revision, gitRevision])

  return {
    value: result?.spaceId === spaceId && result.rpc === rpc ? result.value : undefined,
    unavailable: Boolean(rpc && !supported)
  }
}
