import { t } from '../i18n'
import {
  canReuseConversation, ChatPermissionMode, spaceIdOf, type AgentKind, type ChatReference, type ChatImage,
  type ChatItem, type Conversation
} from '@conclave/protocol'
import { completeConversationDraft, openConversationDraft, perform, selectConversation, useConversationArchiveSupported, useConversationPinSupported, useCore } from '../core-store'
import { proposeHandoff, useHandoffs } from '../chat-handoff'
import { agentLabel } from '../labels'
import { offerDraft } from '../chat-drafts'
import { confirmQuota } from './AgentQuota'
import { ContextMenu, MenuItem, type MenuPoint } from './ContextMenu'
import { ArchiveIcon, CopyIcon, HandoffIcon, PencilIcon, PinIcon, StopIcon, TrashIcon } from './icons'
import { appendDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { keepInitialMessage, sendInitialMessage } from '../initial-messages'
import { currentInstalledAgents, otherInstalledAgent, useInstalledAgents } from '../installed-agents'
import { peerChildrenOf } from '../peer-child-lines'
import { askConfirm } from '../confirm-dialog'
import { localizeChatImages } from '../attachment-images'
import { displayedPermissionMode, readLegacyPermissionModes, wirePermissionMode } from '../start-permissions'

// Every way into a handoff ends in the conversation's composer, with the agent picked there (by
// default the other one here), to be sent from it with whatever the user adds.
export function beginHandoff(conversation: Conversation, agent?: AgentKind, note?: string): void {
  const from = conversation.agent
  const existing = useHandoffs.getState()[conversation.id]
  const target = agent ?? existing?.agent ?? otherInstalledAgent(from, currentInstalledAgents())
  if (!target) {
    useCore.setState({ error: t('ConversationActions.onlyWasFoundOnThisComputerInstallAnother', { value1: agentLabel(from) }) })
    return
  }
  if (note) appendDraft(conversation.id, note, conversation.draftText)
  if (!existing || agent) proposeHandoff(conversation.id, target)
  selectConversation(conversation.id)
}

// A new conversation opens as a page its first message starts.
export function newConversation(projects?: readonly string[]): void {
  openConversationDraft(projects)
}

export function useReuseConversationSupported(): boolean {
  return useCore((state) => state.rpc?.features.includes('conversation-configuration') ?? false)
}

async function reusableConfiguration(conversation: Conversation) {
  return perform(async rpc => {
    const configuration = await rpc.call('conversations.configuration', { id: conversation.id })
    const legacyModes = await readLegacyPermissionModes(configuration.agent, rpc, conversation.nodeId)
    const permissionMode = displayedPermissionMode(configuration.permissionMode, legacyModes)
    return { configuration: { ...configuration, permissionMode }, legacyModes }
  })
}

export async function newConversationFrom(conversation: Conversation): Promise<void> {
  if (!canReuseConversation(conversation)) return
  const snapshot = await reusableConfiguration(conversation)
  if (!snapshot) return
  const { configuration } = snapshot
  const previous = useCore.getState().conversationDraftFrom
  if (previous) saveComposerDraft(previous.key, EMPTY_DRAFT)
  const key = `new-from:${crypto.randomUUID()}`
  openConversationDraft(configuration.projectPaths, { key, title: conversation.title, configuration }, conversation.nodeId)
}

export function deferredStartSupported(): boolean {
  return useCore.getState().rpc?.features.includes('deferred-conversation-start') ?? false
}

// A conversation core just made, opened on its first message. Created with deferStart, it shows
// the message at once while the agent starts; an older core started it already. Resolves whether
// the message is in its hands, so the input it came from knows to clear.
export async function openWithFirstMessage(created: Conversation, text: string, images: readonly ChatImage[], deferred: boolean, references?: ChatReference[], draftId?: string): Promise<boolean> {
  const open = () => {
    useCore.setState((state) => ({ conversations: { ...state.conversations, [created.id]: created } }))
    if (draftId) completeConversationDraft(draftId, created)
    else selectConversation(created.id)
  }
  const { rpc } = useCore.getState()
  if (deferred && rpc) {
    keepInitialMessage(created.id, text, images, references)
    open()
    void sendInitialMessage(created.id, rpc)
    return true
  }
  const ids = images.map((image) => image.id)
  const sent = await perform((rpc) => rpc.call('conversations.send', { id: created.id, text, ...(rpc.features.includes('chat-references') ? { references } : {}), ...(ids.length ? { images: ids } : {}) }))
  open()
  return sent !== null
}

// The composer's other send: the message opens a new conversation on this one's settings, read in
// core as the button in the header reads them, while this one keeps running.
export async function sendToNewConversation(conversation: Conversation, text: string, images: readonly ChatImage[], references?: ChatReference[]): Promise<boolean> {
  if (!canReuseConversation(conversation)) return false
  const snapshot = await reusableConfiguration(conversation)
  if (!snapshot) return false
  const { configuration, legacyModes } = snapshot
  const { agent, projectPaths, model, effort } = configuration
  if (!conversation.nodeId && !confirmQuota(agent)) return false
  const options = useCore.getState().rpc?.features.includes('chat-options') ?? false
  const mode = ChatPermissionMode.safeParse(configuration.permissionMode)
  const deferred = deferredStartSupported()
  const created = await perform((rpc) => rpc.call('conversations.create', {
    agent,
    spaceId: conversation.spaceId ?? 'default',
    ...(conversation.nodeId ? { nodeId: conversation.nodeId } : {}),
    projectPaths,
    ...(deferred ? { deferStart: true } : {}),
    ...startOptions(),
    ...(options ? { ...(mode.success ? wirePermissionMode(mode.data, legacyModes) : {}), ...(configuration.modelProvider == null && model ? { model } : {}), ...(configuration.modelProvider == null && effort ? { effort } : {}) } : {})
  }))
  return created ? openWithFirstMessage(created, text, images, deferred, references) : false
}

// A new conversation holding this one's chat up to a message, opened once core has it. A fork
// before one of the user's messages leaves that message in the new chat's input, to change or send.
export async function forkConversation(id: string, item: ChatItem): Promise<void> {
  const origin = useCore.getState().conversations[id]
  const images = item.kind === 'user' ? await localizeChatImages(item.images, origin?.nodeId ? { nodeId: origin.nodeId, spaceId: spaceIdOf(origin) } : {}) : []
  if (!images) return
  const forked = await perform((rpc) => rpc.call('conversations.fork', { id, stageId: item.stageId, itemId: item.id }))
  if (!forked) return
  if (item.kind === 'user') offerDraft(forked.id, { text: item.text, images, references: item.references })
  useCore.setState(state => ({ conversations: { ...state.conversations, [forked.id]: forked } }))
  selectConversation(forked.id)
}

// What a start tells core: that it may offer bypass, which an older core does not take.
export function startOptions(): { allowBypass?: boolean } {
  const options = useCore.getState().rpc?.features.includes('chat-options') ?? false
  return options ? { allowBypass: true } : {}
}

export function continueConversation(id: string) {
  const chat = useCore.getState().conversations[id]
  if (chat && !chat.nodeId && !confirmQuota(chat.agent)) return Promise.resolve(null)
  return perform((rpc) => rpc.call('conversations.continue', { id, ...startOptions() }))
}

export function stopConversation(id: string) {
  return perform((rpc) => rpc.call('conversations.stop', { id }))
}

export function renameConversation(id: string, title: string) {
  return perform((rpc) => rpc.call('conversations.rename', { id, title }))
}

export function pinConversation(id: string, pinned: boolean) {
  return perform((rpc) => rpc.call('conversations.setPinned', { id, pinned }))
}

export function archiveConversation(id: string, archived: boolean) {
  return perform((rpc) => rpc.call('conversations.setArchived', { id, archived }))
}

export async function deleteConversation(conversation: Conversation): Promise<boolean> {
  if (conversation.deletion?.state === 'running') return false
  if (conversation.deletion) return retryConversationDeletion(conversation.id)
  const { conversations, rpc } = useCore.getState()
  const children = peerChildrenOf(conversation.id, conversations)
  const cleanup = rpc?.features.includes('conversation-session-cleanup')
  const message = children.length > 0
    ? t(cleanup ? 'ConversationDeletion.confirmChildrenWithCleanup' : 'ConversationDeletion.confirmChildren', { count: children.length })
    : t(cleanup ? 'ConversationDeletion.confirm' : 'ConversationActions.deleteThisConversationAndItsChatHistoryProject')
  const confirmed = await askConfirm({
    title: t('ConversationActions.deleteConversation'),
    message,
    confirmLabel: t('ConversationActions.deleteConversation'),
    cancelLabel: t('ConfirmDialog.cancel'),
    danger: true,
  })
  if (!confirmed) return false
  return retryConversationDeletion(conversation.id)
}

export async function retryConversationDeletion(id: string): Promise<boolean> {
  return (await perform((rpc) => rpc.call('conversations.delete', { id }))) !== null
}

export function conversationSessionId(conversation: Pick<Conversation, 'id' | 'providerSessionId'>): { full: string; short: string } {
  const full = conversation.providerSessionId ?? conversation.id
  return { full, short: full.length > 10 ? `${full.slice(0, 8)}…` : full }
}

// The row's right-click menu: the header's actions, and the one place a conversation is deleted.
export function ConversationContextMenu({ conversation, at, onClose, onRename, onHandoff }: {
  conversation: Conversation
  at: MenuPoint
  onClose: () => void
  onRename: () => void
  onHandoff: () => void
}) {
  const pick = (action: () => void) => () => {
    onClose()
    action()
  }
  // Offered only while another agent is installed to take the work.
  const other = otherInstalledAgent(conversation.agent, useInstalledAgents())
  const pinnable = useConversationPinSupported() && !conversation.taskId
  const pinned = conversation.pinnedAt != null
  const archivable = useConversationArchiveSupported() && !conversation.taskId && !conversation.discussionId
  const archived = conversation.archivedAt != null
  const busy = conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
  const reusable = useReuseConversationSupported() && canReuseConversation(conversation)
  const handoff = other && !archived
  const sessionInfo = conversationSessionId(conversation)
  return (
    <ContextMenu at={at} label={t('ConversationActions.actionsForConversation', { value1: conversation.title })} onClose={onClose}>
      {pinnable && !archived && <MenuItem label={pinned ? t('ConversationActions.unpin') : t('ConversationActions.pin')} icon={<PinIcon />} onSelect={pick(() => void pinConversation(conversation.id, !pinned))} />}
      <MenuItem label={t('ConversationActions.rename')} icon={<PencilIcon />} onSelect={pick(onRename)} />
      <MenuItem label={t('ConversationActions.copySessionId')} icon={<CopyIcon />} hint={sessionInfo.short} onSelect={pick(() => { void navigator.clipboard?.writeText(sessionInfo.full) })} />
      {(reusable || handoff || conversation.sessionId) && <>
        <div className="menu-separator" role="separator" />
        {reusable && <MenuItem label={t('ConversationActions.newWithSameConfiguration')} icon={<CopyIcon />} onSelect={pick(() => void newConversationFrom(conversation))} />}
        {handoff && <MenuItem label={t('ConversationActions.handOff')} icon={<HandoffIcon />} onSelect={pick(onHandoff)} />}
        {conversation.sessionId && <MenuItem label={t('ConversationActions.stopConversation')} icon={<StopIcon />} onSelect={pick(() => void stopConversation(conversation.id))} />}
      </>}
      <div className="menu-separator" role="separator" />
      {archivable && (
        <MenuItem
          label={archived ? t('ArchivedBar.unarchive') : t('ConversationActions.archive')}
          icon={<ArchiveIcon />}
          hint={!archived && busy ? t('ConversationActions.waitUntilTheAgentFinishesThisTurn') : null}
          disabled={!archived && busy}
          onSelect={pick(() => void archiveConversation(conversation.id, !archived))}
        />
      )}
      <MenuItem label={t('ConversationActions.deleteConversation')} icon={<TrashIcon />} danger onSelect={pick(() => void deleteConversation(conversation))} />
    </ContextMenu>
  )
}
