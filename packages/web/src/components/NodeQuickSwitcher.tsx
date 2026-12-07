import { useState } from 'react'
import { setSection, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { spaceNodes, nodeTransportText, saveDefaultNode } from '../workspace-nodes'
import { ChevronDownIcon } from './icons'
import { Popover } from './Popover'
import './nodes-hub.css'

export function NodeQuickSwitcher() {
  const { space } = useActiveSpace()
  const all = spaceNodes(useCore(s => s.nodes), space.id)
  const nodes = all.filter(node => node.transport.kind !== 'core')
  const current = nodes.find(node => node.id === space.defaultNodeId)
  const [openSpace, setOpenSpace] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const open = openSpace === space.id
  const label = t('Nodes.switchDefault')
  const online = all.filter(node => node.status === 'online').length
  const select = async (id: string) => {
    if (id === space.defaultNodeId) { setOpenSpace(null); return }
    setSaving(true)
    if (await saveDefaultNode(space, id)) setOpenSpace(null)
    setSaving(false)
  }
  return (
    <div className="menu-anchor node-switcher">
      <button type="button" className="button node-switcher-trigger" data-testid="node-switcher"
        title={current && t(`Nodes.status.${current.status}`)}
        aria-haspopup="dialog" aria-expanded={open} aria-label={label + ' · ' + (current?.label ?? space.defaultNodeId)}
        onClick={() => setOpenSpace(open ? null : space.id)}>
        <span className="node-dot" data-status={online > 0 ? 'online' : 'unknown'} />
        <span className="node-switcher-name">{t('Shell.nodesOnline', { count: online })}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <Popover label={label} align="end" onClose={() => setOpenSpace(null)}>
          <div className="node-switcher-heading">
            <span>{label}</span><span>{t('Nodes.onlineCount', { online, total: all.length })}</span>
          </div>
          <div className="node-options">
            {nodes.map(node => {
              const selected = node.id === space.defaultNodeId
              const status = t(`Nodes.status.${node.status}`)
              const availability = node.status === 'online' ? t('Nodes.idle') : status
              const details = [nodeTransportText(node)]
              if (selected && node.status !== 'online') details.push(status)
              if (node.supportsAgentHost) details.push(t('Nodes.agentHost'))
              return (
                <button key={node.id} type="button" className="node-option" data-node-id={node.id}
                  aria-pressed={selected} disabled={saving} onClick={() => void select(node.id)}>
                  <span className="node-option-title">
                    <span className="node-dot" data-status={node.status} aria-label={status} />
                    <strong>{node.label}</strong>
                    <span className="node-badge">{selected ? t('Nodes.currentDefault') : availability}</span>
                  </span>
                  <span className="node-description">{details.join(' · ')}</span>
                </button>
              )
            })}
          </div>
          <div className="node-switcher-footer">
            <button className="link-button" onClick={() => { setOpenSpace(null); setSection('nodes') }}>{t('Nodes.hub')}</button>
          </div>
        </Popover>
      )}
    </div>
  )
}
