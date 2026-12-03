import { useState } from 'react'
import type { Node } from '@conclave/protocol'
import { perform, refreshSpace, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { nodeCapacity, nodeTransportText, saveDefaultNode } from '../workspace-nodes'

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

export function NodeCardActions({ node, onProbe }: { node: Node; onProbe?: () => void }) {
  const { space } = useActiveSpace()
  const [pending, setPending] = useState<'probe' | 'default' | null>(null)
  const [result, setResult] = useState('')
  const supported = useCore(s => s.rpc?.features.includes('node-connection-test') ?? false)
  const probe = async () => {
    setPending('probe')
    setResult('')
    try {
      const tested = await perform(rpc => rpc.call('nodes.testConnection', { id: node.id }))
      if (tested) {
        setResult(t('Nodes.testResult', { status: t(`Matter.node${tested.status}`) }))
        onProbe?.()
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
      {node.transport.kind !== 'core' && space.defaultNodeId !== node.id && <button type="button" className="button ghost" disabled={Boolean(pending)}
        onClick={() => void makeDefault()}>{t('Nodes.makeDefault')}</button>}
      <button type="button" className="button ghost" data-testid="node-test" disabled={!supported || Boolean(pending)}
        title={supported ? undefined : t('Nodes.testUnsupported')} onClick={() => void probe()}>{t(pending === 'probe' ? 'Nodes.testing' : 'Nodes.testConnection')}</button>
      {result && <span className="node-probe-result" role="status">{result}</span>}
    </>
  )
}
