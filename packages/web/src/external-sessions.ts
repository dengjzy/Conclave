import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { ExternalSession } from '@conclave/protocol'
import { activeSpaceSnapshot, perform, selectConversation, useActiveSpace, useCore } from './core-store'

type ExternalSessionsState = { sessions: ExternalSession[] | null; loading: boolean }
// What the first visit offers to go on with; null until the first scan answers.
export const useExternalSessions = create<ExternalSessionsState>()(() => ({ sessions: null, loading: false }))

// Quietly: a first visit is no place for an error about a folder the user never opened here.
export async function loadExternalSessions(): Promise<void> {
  const { rpc } = useCore.getState()
  if (!rpc || useExternalSessions.getState().loading) return
  if (!rpc.features.includes('session-import')) {
    useExternalSessions.setState({ sessions: [] })
    return
  }
  useExternalSessions.setState({ loading: true })
  try {
    const { sessions } = await rpc.call('sessionImports.list', {})
    useExternalSessions.setState({ sessions, loading: false })
  } catch {
    useExternalSessions.setState((state) => ({ sessions: state.sessions ?? [], loading: false }))
  }
}

export function useExternalSessionsWhen(wanted: boolean, nodeId?: string): ExternalSession[] | null {
  const connected = useCore((state) => state.connection === 'connected')
  const rpc = useCore(state => state.rpc)
  const { space } = useActiveSpace()
  const sessions = useExternalSessions((state) => state.sessions)
  const [scoped, setScoped] = useState<{ nodeId: string; spaceId: string; sessions: ExternalSession[] }>()
  useEffect(() => { if (wanted && connected && !nodeId && sessions === null) void loadExternalSessions() }, [wanted, connected, nodeId, sessions])
  useEffect(() => {
    if (!wanted || !rpc || !nodeId) return
    let live = true
    void rpc.call('sessionImports.list', { nodeId, spaceId: space.id }).then(({ sessions }) => {
      if (live) setScoped({ nodeId, spaceId: space.id, sessions })
    }).catch(() => {})
    return () => { live = false }
  }, [wanted, rpc, nodeId, space.id])
  return nodeId ? (scoped?.nodeId === nodeId && scoped.spaceId === space.id ? scoped.sessions : null) : sessions
}

export async function resumeSession(session: ExternalSession, nodeId?: string): Promise<boolean> {
  const { space } = activeSpaceSnapshot()
  const result = await perform((rpc) => rpc.call('sessionImports.import', { nodeId, spaceId: space.id, sessions: [{ agent: session.agent, sessionId: session.sessionId }] }))
  const conversation = result?.conversations[0]
  if (!conversation) return false
  if (!nodeId) useExternalSessions.setState(({ sessions }) => ({
    sessions: sessions?.map((each) => each.agent === session.agent && each.sessionId === session.sessionId ? { ...each, status: 'imported', conversationId: conversation.id } : each) ?? null
  }))
  useCore.setState(state => ({ conversations: { ...state.conversations, [conversation.id]: conversation } }))
  if (activeSpaceSnapshot().space.id === space.id) selectConversation(conversation.id)
  return true
}
