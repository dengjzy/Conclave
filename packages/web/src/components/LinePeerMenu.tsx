import { useCallback, useEffect, useState } from 'react'
import { peerCliActive, type AgentKind, type Conversation, type Node, type PeerCliTarget, type RpcConnection } from '@conclave/protocol'
import { perform, setConversationPeerCli, useCore } from '../core-store'
import { t } from '../i18n'
import { detectedAgents, useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { localNodeLabel, useCoreNodes } from '../workspace-nodes'
import { Popover } from './Popover'
import './line-controls.css'

export function peerTargetKey(target: PeerCliTarget): string {
  return `${target.nodeId}:${target.agent}`
}

export function togglePeerTarget(current: readonly PeerCliTarget[] | null | undefined, allTargets: readonly PeerCliTarget[], target: PeerCliTarget): PeerCliTarget[] {
  if (current == null) return allTargets.filter(item => item.nodeId !== target.nodeId || item.agent !== target.agent)
  const selected = new Map(current.map(item => [peerTargetKey(item), item]))
  const key = peerTargetKey(target)
  if (!selected.delete(key)) selected.set(key, target)
  return [...selected.values()]
}

function usePeerTargetGroups() {
  const local = useInstalledAgents()
  const nodes = useCoreNodes(true)
  const rpc = useCore(s => s.rpc)
  const [inspection, setInspection] = useState<{ rpc: RpcConnection; nodes: Node[]; agents: Map<string, readonly AgentKind[]> }>()
  useEffect(() => {
    if (!rpc) return
    let live = true
    const agents = new Map<string, readonly AgentKind[]>()
    for (const { id } of nodes) {
      void rpc.call('nodes.inspect', { id })
        .then(result => result.core ? detectedAgents(result.core.environment) : [])
        .catch(() => [])
        .then(found => {
          if (!live) return
          agents.set(id, found)
          setInspection({ rpc, nodes, agents: new Map(agents) })
        })
    }
    return () => { live = false }
  }, [rpc, nodes])
  const remote = inspection?.rpc === rpc && inspection.nodes === nodes ? inspection.agents : undefined
  return [
    { id: 'local', label: localNodeLabel(), agents: local },
    ...nodes.map(node => ({ id: node.id, label: node.label, agents: remote?.get(node.id) }))
  ]
}

function LinePeerOptions({ conversation, disabled, update, apply }: {
  conversation: Conversation; disabled: boolean
  update: (enabled: boolean, targets?: readonly PeerCliTarget[] | null) => void
  apply: () => void
}) {
  const groups = usePeerTargetGroups()
  const active = peerCliActive(conversation)
  const targets = conversation.peerCliTargets
  const allAllowed = targets == null
  const allTargets = groups.flatMap(({ id, agents }) => (agents ?? []).map(agent => ({ nodeId: id, agent })))
  const selected = new Set(targets?.map(peerTargetKey))
  // Changing from All takes a snapshot; don't silently omit a node that's still loading.
  const selecting = disabled || (allAllowed && groups.some(group => !group.agents))
  const idle = conversation.chat?.turn !== 'running' && conversation.chat?.turn !== 'awaiting'
  const label = t('LineBridge.peer')
  return <div className="line-peer-popover">
    <div className="line-peer-header">
      <span>{label}</span>
      <button type="button" className="line-peer-switch" role="switch" aria-label={label} aria-checked={active}
        disabled={disabled} onClick={() => update(!active)} />
    </div>
    {conversation.sessionId !== null && <div className="line-peer-notice">
      <span className="muted">{t('LineBridge.peerNextLaunch')}</span>
      {idle && <button type="button" className="button ghost line-header-action" disabled={disabled} onClick={apply}>{t('LineBridge.peerApplyNow')}</button>}
    </div>}
    {active && <>
      <div className="line-peer-scope">
        <button type="button" className="button line-header-action" aria-pressed={allAllowed} disabled={disabled}
          onClick={() => update(true, null)}>{t('LineBridge.peerScopeAll')}</button>
        <button type="button" className="button line-header-action" aria-pressed={!allAllowed} disabled={selecting}
          onClick={() => { if (allAllowed) update(true, allTargets) }}>{t('LineBridge.peerScopeSelected')}</button>
      </div>
      <div className="line-peer-groups">
        {groups.map(group => <fieldset key={group.id} className="line-peer-group">
          <legend>{group.label}</legend>
          {!group.agents?.length && <div className="muted" role="status">{t(group.agents ? 'LineBridge.peerNodeEmpty' : 'LineBridge.peerNodeLoading')}</div>}
          {group.agents?.map(agent => {
            const target = { nodeId: group.id, agent }
            return <label key={agent} className="line-peer-option">
              <input type="checkbox" checked={allAllowed || selected.has(peerTargetKey(target))} disabled={selecting}
                onChange={() => update(true, togglePeerTarget(targets, allTargets, target))} />
              {agentLabel(agent)}
            </label>
          })}
        </fieldset>)}
      </div>
    </>}
  </div>
}

export function LinePeerMenu({ conversation, disabled }: { conversation: Conversation; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const active = peerCliActive(conversation)
  const label = t('LineBridge.peer')
  const run = async (action: () => Promise<unknown>) => {
    if (pending || disabled) return
    setPending(true)
    try { await action() } finally { setPending(false) }
  }
  return <div className="menu-anchor">
    <button type="button" className="button line-header-action" data-peer-active={active ? 'true' : 'false'}
      aria-haspopup="dialog" aria-expanded={open} disabled={disabled} title={t('LineBridge.peerHint')} onClick={() => setOpen(!open)}>
      <span className="line-peer-indicator" aria-hidden="true" />{label}
      {active && conversation.peerCliTargets != null && <span className="line-peer-count">{conversation.peerCliTargets.length}</span>}
    </button>
    {open && <Popover label={label} align="end" onClose={close}>
      <LinePeerOptions conversation={conversation} disabled={disabled || pending}
        update={(enabled, targets) => void run(() => setConversationPeerCli(conversation.id, enabled, targets))}
        apply={() => void run(() => perform(rpc => rpc.call('conversations.stop', { id: conversation.id })))} />
    </Popover>}
  </div>
}
