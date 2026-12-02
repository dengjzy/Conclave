import { useState } from 'react'
import { openWorkspaceDrawer, setSection, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { spaceNodes } from '../matter-board'
import { nodeCapacity, nodeTransportText, saveDefaultNode } from '../workspace-nodes'
import { ChevronDownIcon } from './icons'
import { Popover } from './Popover'
import './nodes-hub.css'

export function NodeQuickSwitcher() {
  const { space } = useActiveSpace()
  const nodes = spaceNodes(useCore(s => s.nodes), space.id).filter(node => node.transport.kind !== 'core')
  const occupancy = useCore(s => s.nodeOccupancy)
  const current = nodes.find(node => node.id === space.defaultNodeId)
  const [openSpace, setOpenSpace] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const open = openSpace === space.id
  const label = t('Nodes.switchDefault')
  const select = async (id: string) => {
    if (id === space.defaultNodeId) { setOpenSpace(null); return }
    setSaving(true)
    if (await saveDefaultNode(space, id)) setOpenSpace(null)
    setSaving(false)
  }
  return (
    <div className="menu-anchor node-switcher">
      <button type="button" className="button node-switcher-trigger" data-testid="node-switcher"
        title={current && t(`Matter.node${current.status}`)}
        aria-haspopup="dialog" aria-expanded={open} aria-label={label + ' · ' + (current?.label ?? space.defaultNodeId)}
        onClick={() => setOpenSpace(open ? null : space.id)}>
        <span className="node-dot" data-status={current?.status ?? 'unknown'} data-held={Boolean(current && occupancy[current.id])} />
        <span className="node-switcher-name"><span className="node-switcher-prefix">{t('Nodes.prefix')} </span>{current?.label ?? space.defaultNodeId}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <Popover label={label} align="end" onClose={() => setOpenSpace(null)}>
          <div className="node-switcher-heading">
            <span>{label}</span><span>{t('Nodes.onlineCount', { online: nodes.filter(n => n.status === 'online').length, total: nodes.length })}</span>
          </div>
          <div className="node-options">
            {nodes.map(node => {
              const selected = node.id === space.defaultNodeId
              const held = occupancy[node.id] ?? 0
              const status = t(`Matter.node${node.status}`)
              const availability = node.status === 'online' ? t('Nodes.idle') : status
              const details = [nodeTransportText(node), nodeCapacity(node, held)]
              if (selected && node.status !== 'online') details.push(status)
              if (selected && held > 0 && node.leaseMode === 'exclusive') details.push(t('Nodes.inUse'))
              if (node.supportsAgentHost) details.push(t('Matter.hostAgent'))
              return (
                <button key={node.id} type="button" className="node-option" data-node-id={node.id}
                  aria-pressed={selected} disabled={saving} onClick={() => void select(node.id)}>
                  <span className="node-option-title">
                    <span className="node-dot" data-status={node.status} data-held={held > 0} aria-label={status} />
                    <strong>{node.label}</strong>
                    <span className="node-badge">{selected ? t('Nodes.currentDefault') : held ? t('Nodes.inUse') : availability}</span>
                  </span>
                  <span className="node-description">{details.join(' · ')}</span>
                </button>
              )
            })}
          </div>
          <div className="node-switcher-footer">
            <button className="link-button" onClick={() => { setOpenSpace(null); setSection('nodes') }}>{t('Nodes.hub')}</button>
            <button className="link-button" data-testid="node-switcher-configure" onClick={() => { setOpenSpace(null); openWorkspaceDrawer('workflow') }}>{t('Workbench.configureSpace')}</button>
          </div>
        </Popover>
      )}
    </div>
  )
}
