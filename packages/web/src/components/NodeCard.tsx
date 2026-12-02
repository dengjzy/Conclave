import { useState } from 'react'
import type { Node } from '@conclave/protocol'
import { openConversationDraft, openTerminal, perform, refreshSpace, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { nodeCapacity, nodeTransportText, saveDefaultNode, useFederationSupported, useNodeInspection } from '../workspace-nodes'
import { ModelProviderSettings } from './ModelProviderSettings'

export function NodeCardSummary({ node }: { node: Node }) {
  const held = useCore(s => s.nodeOccupancy[node.id] ?? 0)
  const { space } = useActiveSpace()
  return (
    <div className="node-card-summary">
      <div className="node-card-state">
        <span className="node-dot" data-status={node.status} data-held={held > 0} />
        {t(`Matter.node${node.status}`)}
        {held > 0 && <span className="node-badge">{t('Nodes.inUse')}</span>}
        {space.defaultNodeId === node.id && <span className="node-badge node-default">{t('Nodes.currentDefault')}</span>}
        {node.transport.kind === 'core' && <span className="node-badge">{t(node.hasCredential ? 'Nodes.credentialReady' : 'Nodes.credentialMissing')}</span>}
      </div>
      <div className="node-description">{nodeTransportText(node)}</div>
      <div className="node-description">{nodeCapacity(node, held)}{node.supportsAgentHost && ' · ' + t('Matter.hostAgent')}</div>
    </div>
  )
}

export function NodeCardActions({ node, hub = false }: { node: Node; hub?: boolean }) {
  const { space } = useActiveSpace()
  const [pending, setPending] = useState<'probe' | 'default' | null>(null)
  const [result, setResult] = useState('')
  const supported = useCore(s => s.rpc?.features.includes('node-connection-test') ?? false)
  const federation = useFederationSupported()
  const showCore = hub && federation && node.transport.kind === 'core'
  const { inspection, refresh } = useNodeInspection(showCore ? node.id : undefined)
  const probe = async () => {
    setPending('probe')
    setResult('')
    try {
      const tested = await perform(rpc => rpc.call('nodes.testConnection', { id: node.id }))
      if (tested) {
        setResult(t('Nodes.testResult', { status: t(`Matter.node${tested.status}`) }))
        refresh()
        await refreshSpace()
      }
    } finally { setPending(null) }
  }
  const makeDefault = async () => {
    setPending('default')
    try { await saveDefaultNode(space, node.id) } finally { setPending(null) }
  }
  return (
    <>
      {showCore && node.status === 'online' && (
        <>
          <button type="button" className="button ghost" data-testid="node-open-terminal" onClick={() => void openTerminal(undefined, node.id)}>{t('Nodes.openRemoteTerminal')}</button>
          {node.supportsAgentHost && <button type="button" className="button ghost" data-testid="node-new-conversation" onClick={() => openConversationDraft([], null, node.id)}>{t('Nodes.startConversation')}</button>}
        </>
      )}
      {node.transport.kind !== 'core' && space.defaultNodeId !== node.id && <button type="button" className="button ghost" disabled={Boolean(pending)}
        onClick={() => void makeDefault()}>{t('Nodes.makeDefault')}</button>}
      <button type="button" className="button ghost" data-testid="node-test" disabled={!supported || Boolean(pending)}
        title={supported ? undefined : t('Nodes.testUnsupported')} onClick={() => void probe()}>{t(pending === 'probe' ? 'Nodes.testing' : 'Nodes.testConnection')}</button>
      {result && <span className="node-probe-result" role="status">{result}</span>}
      {showCore && inspection?.core && (
        <div className="node-inspection" data-testid="node-inspection">
          <div>{t('Nodes.coreVersion', { version: inspection.core.serverVersion, protocol: inspection.core.protocolVersion })}</div>
          {!inspection.core.compatible && <div>{t('Nodes.incompatible')}</div>}
          <div>{t(inspection.core.daemon ? 'Nodes.runtimeReady' : 'Nodes.runtimeUnavailable', { runtime: 'Daemon' })} · {t(inspection.core.pty ? 'Nodes.runtimeReady' : 'Nodes.runtimeUnavailable', { runtime: 'PTY' })}</div>
          <div aria-label={t('Nodes.cliTools')}>
            {inspection.core.environment?.checks.filter(check => check.status !== 'missing').map(check => [check.tool, check.version].filter(Boolean).join(' ')).join(' · ') || t('Nodes.noTools')}
          </div>
          {inspection.core.modelProviders.map(provider => (
            <div className="node-model-route" key={provider.id}>
              <span>{provider.name} · {provider.defaultModel}</span>
              {node.status === 'online' && node.supportsAgentHost && provider.agents[0] && <button type="button" className="link-button" onClick={() => openConversationDraft([], null, node.id, provider.agents[0], provider.id)}>{t('Nodes.startWithRoute')}</button>}
            </div>
          ))}
          {!inspection.core.modelProviders.length && <div>{t('Nodes.noRoutes')}</div>}
        </div>
      )}
      {showCore && node.status === 'online' && <NodeModelRoutes nodeId={node.id} refresh={refresh} />}
    </>
  )
}

function NodeModelRoutes({ nodeId, refresh }: { nodeId: string; refresh: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="node-route-settings" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t('Nodes.manageRoutes')}</summary>
      {open && <ModelProviderSettings nodeId={nodeId} onChange={refresh} />}
    </details>
  )
}
