import { useState } from 'react'
import type { Node } from '@conclave/protocol'
import { perform, refreshSpace, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { saveDefaultNode } from '../workspace-nodes'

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
        setResult(t('Nodes.testResult', { status: t(`Nodes.status.${tested.status}`) }))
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
      {node.id !== 'local' && node.transport.kind !== 'core' && space.defaultNodeId !== node.id && <button type="button" className="button ghost" disabled={Boolean(pending)}
        onClick={() => void makeDefault()}>{t('Nodes.setAsDefault')}</button>}
      <button type="button" className="button ghost" data-testid="node-test" disabled={!supported || Boolean(pending)}
        title={supported ? undefined : t('Nodes.testUnsupported')} onClick={() => void probe()}>{t(pending === 'probe' ? 'Nodes.testing' : 'Nodes.testConnection')}</button>
      {result && <span className="node-probe-result" role="status">{result}</span>}
    </>
  )
}
