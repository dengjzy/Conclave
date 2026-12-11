import { t } from '../i18n'
import {
  AGENT_KINDS, ChatPermissionMode, canReuseConversation, type ChatReference, type AgentKind, type ChatCatalog, type ChatModel, type Conversation,
  type Node, type RpcParams
} from '@conclave/protocol'
import { resolveModel, useAgentCatalog } from '../agent-models'
import { cancelHandoff, chooseHandoffMode, chooseHandoffModel, proposeHandoff, recordHandoff, useHandoffs } from '../chat-handoff'
import { activeSpaceSnapshot, perform, selectConversation, useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { confirmQuota, modelText } from './AgentQuota'
import { ChatModelPicker, ChatPicker } from './ChatPicker'
import { AgentIcon } from './icons'
import { effortLabel, modeOptions, modeTone } from './ChatOptionsBar'
import { defaultStartMode, displayedPermissionMode, legacyPermissionModes, startModes, wirePermissionMode, type LegacyPermissionModes } from '../start-permissions'
import { startOptions } from './ConversationActions'
import { askConfirm } from '../confirm-dialog'
import { localNodeLabel, useCoreNodes, useNodeInspection } from '../workspace-nodes'

export type ComposerHandoff = {
  from: AgentKind
  originNode: string
  nodeId: string
  canRoute: boolean
  nodes: readonly Node[]
  pickNode: (nodeId: string) => void
  pickAgent: (agent: AgentKind) => void
  // Others installed here, to hand to; none, and the composer offers no switch.
  targets: readonly AgentKind[]
  target: {
    agent: AgentKind
    model: ChatModel | undefined
    catalog: ChatCatalog | null | undefined
    modes: readonly ChatPermissionMode[]
    mode: ChatPermissionMode | null
    options: Pick<RpcParams<'conversations.handoff'>, 'permissionMode' | 'model' | 'effort' | 'clientBypass'>
  } | null
  blocker: string | null
  // A free conversation's agent mid-turn is stopped for it, once the user agrees.
  stopsRunning: boolean
  // Hands the chat over, the message as the note it goes with. Resolves to whether it went.
  send: (note: string, references?: ChatReference[]) => Promise<boolean>
}

// The mode an agent takes over in: the one picked for it, else the one the chat is in where it has
// that, else its own default. Shown before the handoff, so a mode it lacks never drops unseen.
export function handoffMode(agent: AgentKind, offered: readonly ChatPermissionMode[], picked: ChatPermissionMode | undefined, current: string | null | undefined): ChatPermissionMode {
  return offered.find((mode) => mode === picked) ?? offered.find((mode) => mode === current) ?? defaultStartMode(agent, offered)
}

// The composer's switch of agent: picking another agent readies a handoff, which the next send
// carries out; picking the agent at work again calls it off.
export function useComposerHandoff(conversation: Conversation, originModes: LegacyPermissionModes): ComposerHandoff {
  const { id } = conversation
  const rpc = useCore(s => s.rpc)
  const modelsSupported = rpc?.features.includes('handoff-model') ?? false
  const modesSupported = rpc?.features.includes('handoff-mode') ?? false
  const local = useInstalledAgents()
  const nodes = useCoreNodes().filter(node => node.supportsAgentHost)
  const pending = useHandoffs((s) => s[id])
  const from = conversation.agent
  const originNode = conversation.nodeId ?? 'local'
  const commander = canReuseConversation(conversation)
  const nodeId = pending?.nodeId ?? originNode
  const remote = nodeId !== 'local' ? nodeId : undefined
  const moving = nodeId !== originNode
  const { inspection } = useNodeInspection(commander ? remote : undefined)
  const environment = inspection?.core?.environment
  const installed = remote ? (environment ? AGENT_KINDS.filter(agent => environment.checks.some(check => check.tool === agent && check.status !== 'missing')) : AGENT_KINDS) : local
  const targets = commander ? installed.filter(agent => moving || agent !== from) : []
  const choices = commander ? nodes : []
  const picked = pending && commander && (targets.includes(pending.agent) || moving) ? pending : null
  const targetAgent = picked ? installed.includes(picked.agent) ? picked.agent : installed[0] ?? null : null
  const online = !remote || choices.some(node => node.id === remote)
  const catalog = useAgentCatalog(targetAgent, modelsSupported && online, remote)
  const { model, modelId, effort } = resolveModel(catalog, picked ?? {})
  const turn = conversation.sessionId ? (conversation.chat?.turn ?? null) : null
  const stopsRunning = conversation.sessionId !== null && turn !== 'idle'
  const targetModes = legacyPermissionModes(targetAgent, rpc, nodeId, inspection?.core?.features)
  const modes = targetAgent && modesSupported ? startModes(targetAgent, model, targetModes) : []
  const mode = picked && targetAgent && modes.length > 0 ? handoffMode(targetAgent, modes, picked.permissionMode, displayedPermissionMode(conversation.chatOptions?.permissionMode, originModes)) : null
  const target = targetAgent && {
    agent: targetAgent,
    model,
    catalog,
    modes,
    mode,
    options: { ...(mode ? wirePermissionMode(mode, targetModes) : {}), ...(modelsSupported ? { model: modelId ?? null, effort: effort ?? null } : {}) }
  }
  const blocker = !online || conversation.nodeOffline ? t('Nodes.offlineHistory') : null
  const pickNode = (next: string) => {
    if (next === originNode) cancelHandoff(id)
    else proposeHandoff(id, targetAgent ?? from, { nodeId: next })
  }
  const pickAgent = (agent: AgentKind) => {
    if (agent === from && !moving ) cancelHandoff(id)
    else proposeHandoff(id, agent, { nodeId: pending?.nodeId })
  }
  const send = async (note: string, references?: ChatReference[]) => {
    if (!target || blocker) return false
    if (stopsRunning) {
      const confirmed = await askConfirm({
        title: t('ConfirmDialog.warning'),
        message: t('ChatHandoff.stopTheCurrentAndHandOffTo', { value1: agentLabel(from), value2: agentLabel(target.agent) }),
        confirmLabel: t('ConfirmDialog.confirm'),
        cancelLabel: t('ConfirmDialog.cancel'),
        danger: true,
      })
      if (!confirmed) return false
    }
    if (!remote && !confirmQuota(target.agent, modelText(target.model))) return false
    const result = await perform(rpc => rpc.call('conversations.handoff', {
      id, agent: target.agent, note, ...(rpc.features.includes('chat-references') ? { references } : {}), stopRunning: stopsRunning, ...startOptions(), ...target.options,
      ...(moving ? { nodeId } : {})
    }))
    if (result) {
      cancelHandoff(id)
      if (result.id !== id) {
        useCore.setState(s => ({ conversations: { ...s.conversations, [result.id]: result } }))
        recordHandoff(result.id, id)
        if (activeSpaceSnapshot().space.id === (result.spaceId ?? 'default')) selectConversation(result.id)
      }
    }
    return result !== null
  }
  return { from, originNode, nodeId, canRoute: commander, nodes: choices, targets, target, blocker, stopsRunning, send, pickNode, pickAgent }
}

// Who the chat is with, and the switch to another agent; the picked one stands out until it is sent.
export function HandoffAgentPicker({ handoff, disabled }: { handoff: ComposerHandoff; disabled: boolean }) {
  const { from, targets, target } = handoff
  return (
    <ChatPicker
      label="Agent"
      value={target?.agent ?? from}
      placeholder={agentLabel(from)}
      options={[
        { value: from, label: agentLabel(from), icon: <AgentIcon agent={from} /> },
        ...targets.filter(agent => agent !== from).map((agent) => ({ value: agent, label: agentLabel(agent), icon: <AgentIcon agent={agent} /> }))
      ]}
      tone={target ? 'handoff' : undefined}
      disabled={disabled}
      onChange={value => handoff.pickAgent(targets.find(each => each === value) ?? from)}
    />
  )
}

export function HandoffNodePicker({ handoff, disabled }: { handoff: ComposerHandoff; disabled: boolean }) {
  if (!handoff.canRoute || (handoff.nodes.length === 0 && handoff.originNode === 'local')) return null
  const nodes = handoff.nodes
  const missing = handoff.nodeId !== 'local' && !nodes.some(node => node.id === handoff.nodeId)
  return <select className="input node-picker composer-node-picker" data-testid="handoff-node" aria-label={t('Nodes.handoffTarget')} value={handoff.nodeId} disabled={disabled} onChange={event => handoff.pickNode(event.target.value)}>
    <option value="local">{localNodeLabel()}</option>
    {missing && <option value={handoff.nodeId} disabled>{handoff.nodeId}</option>}
    {nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}
  </select>
}

// The permission mode the agent taking over starts in, where core takes it.
export function HandoffModePicker({ conversationId, handoff }: { conversationId: string; handoff: ComposerHandoff }) {
  const { target } = handoff
  if (!target?.mode) return null
  return (
    <ChatPicker
      label={t('ChatHandoff.permissionMode')}
      value={target.mode}
      placeholder={t('ChatHandoff.permissionMode')}
      options={modeOptions(target.agent, target.modes)}
      tone={modeTone(target.mode)}
      onChange={(value) => {
        const picked = ChatPermissionMode.safeParse(value)
        if (picked.success) chooseHandoffMode(conversationId, picked.data)
      }}
    />
  )
}

// The model and effort the agent taking over starts in, where core takes them.
export function HandoffModelPicker({ conversationId, catalog }: { conversationId: string; catalog: ChatCatalog | null | undefined }) {
  const pending = useHandoffs((s) => s[conversationId])
  const { modelId, defaultModel, effort } = resolveModel(catalog, pending ?? {})
  if (!catalog?.models.length) return null
  return (
    <ChatModelPicker
      align="start"
      models={catalog.models.map((each) => ({ value: each.id, label: each.label, description: each.description, efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })) }))}
      model={modelId ?? defaultModel?.id ?? null}
      effort={effort ?? null}
      onModel={(model) => {
        const efforts = catalog.models.find((each) => each.id === model)?.efforts ?? []
        chooseHandoffModel(conversationId, { model, ...(effort && efforts.includes(effort) ? { effort } : {}) })
      }}
      onEffort={(next) => chooseHandoffModel(conversationId, { model: modelId ?? defaultModel?.id, effort: next })}
    />
  )
}
