import { MAX_CONVERSATION_PROJECTS } from '@conclave/protocol'
import { useEffect, useId, useRef, useState } from 'react'
import { addSpaceProjects, openConnectNode, openConversationDraft, useActiveSpace, useRemoteWorkspaceSupported } from '../core-store'
import { t } from '../i18n'
import { nodeTransportText, spaceNodes, useCoreNodes } from '../workspace-nodes'
import { FolderBrowserModal } from './FolderBrowserModal'
import { CloudIcon, CloseIcon, FolderIcon, MonitorIcon, PlusIcon } from './icons'
import { projectName } from './ProjectPicker'

export function CreateProjectDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const { space } = useActiveSpace()
  const remoteWorkspaceSupported = useRemoteWorkspaceSupported()
  const remoteNodes = spaceNodes(useCoreNodes(false), space.id)
    .filter(node => node.supportsAgentHost)
    .sort((a, b) => Number(b.status === 'online') - Number(a.status === 'online'))
  const [mode, setMode] = useState<'local' | 'remote'>('local')
  const [folders, setFolders] = useState<string[]>([])
  const [browsingLocal, setBrowsingLocal] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string>()
  const [remoteDir, setRemoteDir] = useState('')
  const [browsingRemote, setBrowsingRemote] = useState(false)
  const selectedNode = remoteNodes.find(node => node.id === selectedNodeId) ?? remoteNodes[0]
  const canCreate = mode === 'local' ? folders.length > 0 : selectedNode?.status === 'online'

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal()
    return () => {
      if (dialog?.open) dialog.close()
    }
  }, [])

  const submit = () => {
    if (!canCreate) return
    if (mode === 'local') {
      onClose()
      void addSpaceProjects(space.id, folders.map(path => ({ nodeId: 'local', path })))
      openConversationDraft(folders, null, 'local')
    } else if (selectedNode) {
      const directory = remoteDir.trim()
      onClose()
      if (directory) void addSpaceProjects(space.id, [{ nodeId: selectedNode.id, path: directory }])
      openConversationDraft(directory ? [directory] : [], null, selectedNode.id)
    }
  }

  return (
    <>
      <dialog
        ref={dialogRef}
        className="modal create-project-modal"
        aria-labelledby={titleId}
        onClick={event => {
          if (event.target === event.currentTarget) onClose()
        }}
        onCancel={event => {
          event.preventDefault()
          onClose()
        }}
      >
        <div className="modal-body create-project-body">
          <header className="modal-header">
            <h2 id={titleId}>{t('CreateProject.title')}</h2>
            <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={onClose}>
              <CloseIcon />
            </button>
          </header>
          <div className="create-project-tabs" role="tablist" aria-labelledby={titleId}>
            <button type="button" role="tab" aria-selected={mode === 'local'} data-testid="create-project-local" onClick={() => setMode('local')}>
              <MonitorIcon /><span>{t('CreateProject.thisComputer')}</span>
            </button>
            <button type="button" role="tab" aria-selected={mode === 'remote'} data-testid="create-project-remote" onClick={() => setMode('remote')}>
              <CloudIcon /><span>{t('CreateProject.remote')}</span>
            </button>
          </div>
          {mode === 'local' ? (
            <>
              <div className="create-project-label">{t('CreateProject.selectFolders')}</div>
              {folders.length > 0 && (
                <ul className="create-project-folders">
                  {folders.map(path => (
                    <li key={path}>
                      <FolderIcon />
                      <span>
                        <strong>{projectName(path)}</strong>
                        <span className="mono muted" title={path}>{path}</span>
                      </span>
                      <button type="button" className="icon-button" aria-label={t('ProjectPicker.remove', { value1: projectName(path) })}
                        onClick={() => setFolders(current => current.filter(folder => folder !== path))}>
                        <CloseIcon />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {folders.length < MAX_CONVERSATION_PROJECTS && (
                <button type="button" className="create-project-add" data-testid="create-project-add-folder" onClick={() => setBrowsingLocal(true)}>
                  <PlusIcon /><span>{t('CreateProject.addFolder')}</span>
                </button>
              )}
            </>
          ) : remoteNodes.length === 0 ? (
            <>
              <p className="muted create-project-empty">{t('CreateProject.noRemoteNodes')}</p>
              <button type="button" className="create-project-add" data-testid="create-project-connect-node" onClick={() => { onClose(); openConnectNode() }}>
                <PlusIcon /><span>{t('CreateProject.connectRemoteNode')}</span>
              </button>
            </>
          ) : (
            <>
              <div className="create-project-nodes" role="radiogroup" aria-label={t('CreateProject.chooseNode')}>
                {remoteNodes.map(node => (
                  <button key={node.id} type="button" role="radio" aria-checked={node.id === selectedNode?.id}
                    disabled={node.status !== 'online'} onClick={() => setSelectedNodeId(node.id)}>
                    <span className="node-option-title">
                      <span className="node-dot" data-status={node.status} aria-label={t(`Nodes.status.${node.status}`)} />
                      <strong>{node.label}</strong>
                    </span>
                    <span className="node-description">{nodeTransportText(node)}</span>
                  </button>
                ))}
              </div>
              <div className="create-project-label">{t('Nodes.remoteDirectory')}</div>
              <div className="create-project-remote-dir">
                <input className="input mono" aria-label={t('Nodes.remoteDirectory')} value={remoteDir} onChange={event => setRemoteDir(event.target.value)} placeholder={t('Nodes.remoteDirectory')} />
                {remoteWorkspaceSupported && selectedNode?.status === 'online' && (
                  <button type="button" className="button" onClick={() => setBrowsingRemote(true)}>
                    <FolderIcon />{t('Nodes.browseRemoteDirectory')}
                  </button>
                )}
              </div>
            </>
          )}
          <footer className="create-project-footer">
            <button type="button" className="button create-project-skip" data-testid="create-project-skip" onClick={() => { onClose(); openConversationDraft([]) }}>
              {t('CreateProject.skip')}
            </button>
            {canCreate && <button type="button" className="button primary create-project-confirm" data-testid="create-project-confirm" onClick={submit}>
              {t('CreateProject.create')}
            </button>}
          </footer>
        </div>
      </dialog>
      {browsingLocal && <FolderBrowserModal initialPath={folders[0]}
        onSelect={picked => {
          setBrowsingLocal(false)
          setFolders(current => current.includes(picked) ? current : [...current, picked])
        }}
        onClose={() => setBrowsingLocal(false)} />}
      {browsingRemote && selectedNode && <FolderBrowserModal initialPath={remoteDir.trim()} nodeId={selectedNode.id} spaceId={space.id} nodeLabel={selectedNode.label}
        onSelect={picked => { setRemoteDir(picked); setBrowsingRemote(false) }}
        onClose={() => setBrowsingRemote(false)} />}
    </>
  )
}
