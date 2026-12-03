import { createContext, useContext, useEffect, useState } from 'react'
import { spaceIdOf, type Conversation, type RoomMessage } from '@conclave/protocol'
import { perform, useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { agentLabel } from '../labels'

export const paneText = (zh: string, en: string) => getLocale() === 'en' ? en : zh
export const WorkspaceRoom = createContext<{
  messages: RoomMessage[]
  send: (chat: Conversation, text: string, ref?: string) => Promise<boolean>
  peers: Conversation[]
} | null>(null)

export function peerStatus(chat: Conversation) {
  if (chat.nodeOffline) return paneText('离线 · 只读', 'Offline · read only')
  if (chat.workspaceReadOnly || chat.archivedAt || chat.chatOptions?.permissionMode === 'readOnly') return paneText('只读', 'Read only')
  return chat.chat?.turn === 'running' ? paneText('回复中', 'Responding') : paneText('空闲', 'Idle')
}

export function useWorkspacePeers(spaceId: string, tabId: string, matterId?: string) {
  const rpc = useCore(s => s.rpc)
  const conversations = useCore(s => s.conversations)
  const peers = Object.values(conversations).filter(chat => spaceIdOf(chat) === spaceId && !chat.workflowManaged && !chat.deletion &&
    !chat.parentConversationId && !chat.taskId && !chat.squadRunId && !chat.discussionId && !chat.routineId && !chat.helperOf)
  const [messages, setMessages] = useState<RoomMessage[]>([])
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!rpc) return
    let active = true
    let pending = false
    async function read() {
      if (pending || !rpc) return
      pending = true
      try {
        const rows = await rpc.call('workspace.roomMessages', { spaceId, tabId })
        if (active) setMessages(rows)
      } catch { /* The connection will retry after reconnect. */ }
      finally { pending = false }
    }
    void read()
    const timer = setInterval(() => void read(), 2200)
    return () => { active = false; clearInterval(timer) }
  }, [rpc, spaceId, tabId, revision])
  async function send(chat: Conversation, text: string, ref = crypto.randomUUID().toString()) {
    const answer = await perform(rpc => rpc.call('workspace.summon', { spaceId, tabId, matterId, id: ref, conversationId: chat.id, text }))
    refresh(n => n + 1)
    return Boolean(answer)
  }
  return { peers, messages, send }
}

// A typed mention may include the node to disambiguate two sessions of the same harness.
export function useRoomMention() {
  const room = useContext(WorkspaceRoom)
  return async (text: string): Promise<'ordinary' | 'sent' | 'held'> => {
    if (!room) return 'ordinary'
    const match = /^@([^\s]+)\s+([\s\S]+)$/.exec(text.trim())
    if (!match) return 'ordinary'
    const token = match[1]?.toLowerCase()
    const candidates = room.peers.filter(chat => [chat.agent, chat.id, chat.title, `${chat.agent}@${chat.nodeId ?? 'local'}`]
      .some(alias => alias.toLowerCase() === token))
    if (!candidates.length) return 'ordinary'
    const chat = candidates[0]
    if (candidates.length !== 1 || !chat) {
      useCore.setState({ error: paneText('同名成员，请在 @ 成员中选择会话。', 'Choose a session from @ members to disambiguate this mention.') })
      return 'held'
    }
    return await room.send(chat, match[2] ?? '') ? 'sent' : 'held'
  }
}

export function RoomTranscript({ empty = false, rows }: { empty?: boolean; rows?: RoomMessage[] }) {
  const room = useContext(WorkspaceRoom)
  if (!room) return null
  const messages = rows ?? room.messages
  if (!messages.length) return empty ? <p className="pane-empty">{paneText('选择 @ 成员即可发送消息。', 'Use @ Members to send a message.')}</p> : null
  return <div className="room-transcript">{messages.map(row => <article key={row.id} data-testid="room-message">
    <header><strong>@{agentLabel(row.agent)}</strong><span className="node-badge">{row.nodeId}</span><small>{row.status === 'deferred' ? paneText('已暂存 · 待发送', 'Deferred · pending') : paneText('已送达', 'Delivered')}</small></header>
    <p>{row.text}</p>{row.reply && <blockquote>{row.reply}</blockquote>}
    {row.status === 'deferred' && <button className="link-button" onClick={() => {
      const chat = room.peers.find(chat => chat.id === row.conversationId)
      if (chat) void room.send(chat, row.text, row.id)
    }}>{paneText('重试发送', 'Retry delivery')}</button>}
  </article>)}</div>
}

export function RoomMembers({ close }: { close: () => void }) {
  const room = useContext(WorkspaceRoom)
  const [target, select] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const chat = room?.peers.find(chat => chat.id === target)
  return <div className="pane-members" role="dialog" aria-label={t('WorkspacePane.messageMember')} data-testid="room-members">
    <header><strong>{t('WorkspacePane.messageMember')}</strong><button onClick={close} aria-label={paneText('关闭', 'Close')}>×</button></header>
    <div className="pane-peer-pills">{room?.peers.map(peer => <button key={peer.id} data-testid={`room-peer-${peer.id}`} aria-pressed={target === peer.id} onClick={() => select(peer.id)}>
      <strong>@{agentLabel(peer.agent)}</strong><span>{peer.nodeId ?? 'local'}</span><small>{peerStatus(peer)}</small><span>{peer.title}</span>
    </button>)}</div>
    {!room?.peers.length && <p className="pane-empty">{paneText('此工作台暂无可接收消息的会话。', 'This workbench has no conversations available for messaging.')}</p>}
    {chat && <form onSubmit={async e => {
      e.preventDefault()
      if (!text.trim() || !room || busy) return
      setBusy(true)
      try { if (await room.send(chat, text.trim())) close() } finally { setBusy(false) }
    }}><textarea autoFocus className="input" data-testid="room-summon-text" value={text} onChange={e => setText(e.target.value)} aria-label={paneText('给成员的消息', 'Message to member')} />
    <button className="button" data-testid="room-summon-send" disabled={busy || !text.trim()}>{chat.nodeOffline || chat.workspaceReadOnly ? paneText('暂存消息', 'Defer message') : paneText('发送', 'Send')}</button></form>}
  </div>
}
